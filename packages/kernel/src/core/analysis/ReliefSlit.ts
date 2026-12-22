/**
 * Relief slits: a cut along a ruling, from one edge of a piece, that lets
 * the piece lie on a twisted face with less strain than it takes whole,
 * at the cost of a short wedge in place of a seam across the whole piece.
 *
 * A flat piece laid on a face that does not develop must stretch
 * somewhere. Cutting it into narrower strips is one answer, and costs a
 * seam along the whole length. A slit cut part way along a ruling lets
 * the material near the edge move, and leaves the piece whole beyond the
 * slit's tip. Laid flat, the slit's two lips either cross or open:
 *
 * - On a ruled face (Gaussian curvature below zero) the edge of the face
 *   is longer than a flat piece's edge can be, so the lips cross. The
 *   piece is cut back to one lip, and the wedge between the lips is cut
 *   as its own piece, a **gusset**, set into the slit.
 * - Where the curvature is above zero the lips open: the wedge between
 *   them is left out and the lips are joined, a **dart**.
 *
 * Choices:
 *
 * - **Where.** The caller asks for a slit and may say where: the value
 *   across the piece (`at`) and the edge it starts from (`from`). Left
 *   out, the slit goes along the grid line beside the piece's worst
 *   strain (the strain field of the whole piece, laid as-rigidly-as-
 *   possible), from whichever edge relieves it more.
 * - **How long.** From the strain field: at least as far from the edge
 *   as the over-limit cells beside the cut line reach; then each longer
 *   length a row at a time, keeping the shortest within the material's
 *   limits, or, if none is, the one with the least strain. Strain is not
 *   monotonic in the length: past a point the slit's tip concentrates it.
 * - **Wedge.** The flat outline between the two lips, from the tip to
 *   the edge along one and back along the other.
 *
 * The kernel only places and sizes a slit the caller asks for. Whether a
 * piece is slit at all is the user's choice.
 *
 * Pure: nothing here edits the model, and every symbol is internal.
 */
import { say, sentences } from '../messages/say';
import { Vector2, type Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import type { MaterialSpec } from './Material';
import { pieceMaterialStrain, relaxedBand, type GrainPlacement, type MaterialStrainUse } from './MaterialStrain';
import { bandSurfaceMap, layBand } from './StripSplit';
import { shoelaceArea as polygonArea } from '../math/PlanarPolygon';
import { refuse, type FabricationRefusal } from './FabricationRefusal';
import * as libm from '../math/fdlibm';

/**
 * Options of {@link reliefSlit}.
 * @internal
 */
export interface ReliefSlitOptions {
    /** The ruling family the slit follows. Default: the first the face has, `'u'` then `'v'`. */
    ruling?: 'u' | 'v';
    /** The piece, as the values across the face's rulings it spans. Default: the whole face, `[0, 1]`. */
    span?: readonly [number, number];
    /** Where the slit is cut, a value across the rulings inside `span`. Default: at the strain field's peak. */
    at?: number;
    /** The edge the slit starts from: `'start'` (`t = 0`) or `'end'` (`t = 1`). Default: the edge nearer the peak. */
    from?: 'start' | 'end';
    /** How the material's main direction lies on the piece. Default `'length'`: along the rulings. */
    grain?: GrainPlacement;
}

/**
 * The wedge between the lips of a slit, laid flat.
 * @internal
 */
export interface SlitWedge {
    /**
     * `'gusset'`: the lips cross, so the piece is cut back to one lip and
     * the wedge is cut as its own piece. `'dart'`: the lips open, so the
     * wedge is left out and the lips are joined.
     */
    kind: 'gusset' | 'dart';
    /** From the tip, along the left lip to the edge, then back along the right lip. */
    outline: Vector2[];
    /** The wedge's width at the edge. */
    width: number;
    area: number;
}

/**
 * A slit placed and sized on one piece.
 * @internal
 */
export interface ReliefSlit {
    faceId: string;
    materialId: string;
    ruling: 'u' | 'v';
    span: [number, number];
    /** The value across the rulings the slit follows (on the grid, nearest the one asked for). */
    at: number;
    from: 'start' | 'end';
    /** The slit's length on the surface. */
    length: number;
    /** The slit's length as a fraction of the ruling it follows. */
    fraction: number;
    /** The piece laid flat with the slit cut: its outline, running in and out along the slit's lips. */
    outline: Vector2[];
    /** The wedge between the lips. */
    wedge: SlitWedge;
    /** The piece's use of the material whole, and with the slit. */
    before: MaterialStrainUse;
    after: MaterialStrainUse;
    withinLimits: boolean;
}

/** Quads laid across the piece before relaxing: the grid's columns. */
const LAY_CELLS = 16;

type Band = ReturnType<typeof relaxedBand>;

/**
 * A relief slit on `face`, cut from `material`: placed where asked, or at
 * the piece's worst strain, and sized from the strain field. A string
 * says why there is none: no rulings to cut along, a piece within its
 * limits whole, or a place off the piece.
 * @internal
 */
export function reliefSlit(face: Face, material: MaterialSpec, options: ReliefSlitOptions = {}): ReliefSlit | FabricationRefusal {
    const families = options.ruling ? [options.ruling] : (['u', 'v'] as const);
    const ruling = families.find((r) => bandSurfaceMap(face, r));
    if (!ruling) return refuse('not-ruled-or-patch', sentences(say('reliefSlit/not-ruled-or-patch')));
    const S = bandSurfaceMap(face, ruling)!;
    const [a0, a1] = options.span ?? [0, 1];
    if (!(a1 > a0) || a0 < 0 || a1 > 1) return refuse('span-out-of-range', sentences(say('reliefSlit/span-out-of-range')));
    const laid = layBand(S, a0, a1, LAY_CELLS);
    if (!laid) return refuse('cannot-lay-flat', sentences(say('reliefSlit/cannot-lay-flat')));
    const T = (s: number, t: number): Vector3 => S(a0 + s * (a1 - a0), t);
    const relax = (slit?: { column: number; rows: number; from: 'start' | 'end' }) => relaxedBand(T, laid.p, laid.q, slit);
    const measure = (band: Band) => pieceMaterialStrain(band.flat, band.space, band.triangles, material, grainAngle(band, options.grain ?? 'length'));

    const whole = relax();
    const before = measure(whole);
    if (before.use.worst <= 1) return refuse('within-limits', sentences(say('reliefSlit/within-limits', { material: material.id })));
    const { cols, rows } = whole;

    // Where: the grid line asked for, or the one beside the worst cells.
    let column: number;
    if (options.at !== undefined) {
        if (!(options.at > a0 && options.at < a1)) return refuse('slit-off-piece', sentences(say('reliefSlit/slit-off-piece')));
        column = Math.round(((options.at - a0) / (a1 - a0)) * cols);
        if (column <= 0 || column >= cols) return refuse('slit-off-piece', sentences(say('reliefSlit/slit-off-piece#too-near')));
    } else {
        column = 1;
        let worst = -1;
        for (let i = 1; i < cols; i++) {
            const u = columnUse(before.triangleUse, cols, rows, i, 0, rows);
            if (u > worst) { worst = u; column = i; }
        }
    }
    const sized = (options.from ? [options.from] : (['start', 'end'] as const)).map((from) => sizeSlit(relax, measure, before.triangleUse, cols, rows, column, from));
    const best = sized.reduce((a, b) => (better(b, a) ? b : a));

    const { band, k, from } = best;
    const idx = (i: number, j: number) => j * (cols + 1) + i;
    const rowAt = (n: number) => (from === 'start' ? n : rows - n);
    // The lips, from the tip to the edge.
    const left: number[] = [], right: number[] = [];
    for (let n = k; n >= 0; n--) {
        left.push(idx(column, rowAt(n)));
        right.push(n === k ? idx(column, rowAt(n)) : band.slitCopy[n]);
    }
    // Across the piece, left to right: the right lip sits right of the left one when they open.
    const across = band.width.clone().normalize();
    const width = band.flat[right[k]].clone().sub(band.flat[left[k]]).dot(across);
    const outline = [...left.map((v) => band.flat[v].clone()), ...right.slice(1).reverse().map((v) => band.flat[v].clone())];
    const wedge: SlitWedge = { kind: width < 0 ? 'gusset' : 'dart', outline, width: Math.abs(width), area: Math.abs(polygonArea(outline)) };

    const tip = band.space[idx(column, rowAt(k))];
    const edge = band.space[idx(column, rowAt(0))];
    const fullRuling = band.space[idx(column, 0)].distanceTo(band.space[idx(column, rows)]);
    return {
        faceId: face.id, materialId: material.id, ruling, span: [a0, a1],
        at: a0 + (column / cols) * (a1 - a0), from,
        length: tip.distanceTo(edge),
        fraction: fullRuling > 0 ? tip.distanceTo(edge) / fullRuling : 0,
        outline: outlineOf(band, column, k, from),
        wedge,
        before: before.use, after: best.strain.use,
        withinLimits: best.strain.use.worst <= 1,
    };
}

type Measure = (band: Band) => ReturnType<typeof pieceMaterialStrain>;
type Relax = (slit?: { column: number; rows: number; from: 'start' | 'end' }) => Band;
interface Sized { k: number; from: 'start' | 'end'; band: Band; strain: ReturnType<typeof pieceMaterialStrain> }

/** `a` is the better slit: within the limits and shorter, or else less strained. */
function better(a: Sized, b: Sized): boolean {
    const aIn = a.strain.use.worst <= 1, bIn = b.strain.use.worst <= 1;
    if (aIn !== bIn) return aIn;
    if (aIn) return a.k < b.k;
    return a.strain.use.worst < b.strain.use.worst;
}

/** The slit along grid line `column` from edge `from`: the shortest within the limits, or the least strained. */
function sizeSlit(relax: Relax, measure: Measure, use: Float32Array, cols: number, rows: number, column: number, from: 'start' | 'end'): Sized {
    // At least as far as the over-limit cells beside the cut line reach from the edge.
    let reach = 1;
    for (let k = 1; k < rows; k++) {
        const j = from === 'start' ? k - 1 : rows - k;
        if (columnUse(use, cols, rows, column, j, j + 1) > 1) reach = k;
    }
    let best: Sized | null = null;
    for (let k = reach; k < rows; k++) {
        const band = relax({ column, rows: k, from });
        const tried: Sized = { k, from, band, strain: measure(band) };
        if (!best || better(tried, best)) best = tried;
        if (tried.strain.use.worst <= 1) break;
    }
    return best!;
}

/** The angle of the material's main direction in a band's flat frame. */
function grainAngle(band: Band, grain: GrainPlacement): number {
    const base = libm.atan2(band.length.y, band.length.x);
    if (grain === 'length') return base;
    if (grain === 'width') return base + Math.PI / 2;
    return base + grain.angle;
}

/** The worst use of the cells either side of grid line `i`, rows `j0` to `j1`. */
function columnUse(use: Float32Array, cols: number, rows: number, i: number, j0: number, j1: number): number {
    let worst = 0;
    for (let j = Math.max(0, j0); j < Math.min(rows, j1); j++) {
        for (const c of [i - 1, i]) {
            if (c < 0 || c >= cols) continue;
            const t = 2 * (j * cols + c);
            worst = Math.max(worst, use[t], use[t + 1]);
        }
    }
    return worst;
}

/** The flat outline of a slit band, around its sides and in and out along the slit's lips. */
function outlineOf(band: Band, column: number, k: number, from: 'start' | 'end'): Vector2[] {
    const { flat, cols, rows, slitCopy } = band;
    const idx = (i: number, j: number) => j * (cols + 1) + i;
    const row = (n: number) => (from === 'start' ? n : rows - n);
    // The left lip (the grid's own vertices) and the right lip (their copies), each from the edge to the tip.
    const leftLip: number[] = [], rightLip: number[] = [];
    for (let n = 0; n < k; n++) { leftLip.push(idx(column, row(n))); rightLip.push(slitCopy[n]); }
    const tip = idx(column, row(k));
    const out: number[] = [];
    // Along t = 0, left to right: in along the left lip, out along the right.
    for (let i = 0; i <= cols; i++) {
        if (from === 'start' && i === column) out.push(...leftLip, tip, ...rightLip.slice().reverse());
        else out.push(idx(i, 0));
    }
    for (let j = 1; j <= rows; j++) out.push(idx(cols, j));
    // Along t = 1, right to left: in along the right lip, out along the left.
    for (let i = cols - 1; i >= 0; i--) {
        if (from === 'end' && i === column) out.push(...rightLip, tip, ...leftLip.slice().reverse());
        else out.push(idx(i, rows));
    }
    for (let j = rows - 1; j > 0; j--) out.push(idx(0, j));
    return out.map((v) => flat[v].clone());
}

