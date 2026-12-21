/**
 * The membrane route: a face patterned for a coated fabric that is cut
 * from a roll, joined at welded or sewn seams, and installed in tension.
 *
 * A membrane takes no compression (it wrinkles) and little stretch, so it
 * is not cut to a strain tolerance as a sheet is. It is cut into panels
 * as wide as the roll allows, each laid flat with the least strain, then
 * cut short by the material's compensation so that, stretched onto the
 * surface, it is in tension everywhere.
 *
 * - **Panels.** The face is cut along one family of its lines (a ruled
 *   face's rulings, a patch's iso-curves), each panel as wide as fits the
 *   roll once the seam allowances and the kerf are taken off. A ruling is
 *   straight, so on a ruled face every seam is a geodesic, as membrane
 *   practice wants; a patch's iso-curves in general are not.
 * - **Flat.** Each panel is laid on the surface as-rigidly-as-possible
 *   (`MaterialStrain.relaxedBand`), the warp along the panel's length.
 * - **Compensation.** The flat panel is shrunk by the material's warp and
 *   fill compensation about its center. With `decompensateFixedEdges`,
 *   the shrink fades out toward the face's own edges (the panel ends, and
 *   the outer sides of the first and last panels), which are fixed to
 *   hardware and keep their true length.
 * - **Check.** The installed strain is read in the material's axes
 *   (`MaterialStrain.ts`): any compression, where the compensation is
 *   smaller than the strain the flattening left, is over the limit.
 * - **Roll.** Each panel's width across the warp against the roll, and the
 *   yield: panel area over the roll area the panels use end to end.
 *
 * Pure: nothing here edits the model, and every symbol is internal.
 */
import { Vector2, type Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import type { MaterialSpec, SeamType } from './Material';
import { pieceMaterialStrain, relaxedBand, type PieceMaterialStrain } from './MaterialStrain';
import { goreSeams, seamOptionsFor, type PieceSeams, type SeamOptions } from './PieceSeams';
import { bandSurfaceMap, layBand } from './StripSplit';
import { shoelaceArea as signedArea } from '../math/PlanarPolygon';
import { isRefusal, refuse, type FabricationRefusal } from './FabricationRefusal';
import { say, sentences } from '../messages/say';
import * as libm from '../math/fdlibm';

/**
 * Options of {@link membranePattern}: the caller's choices.
 * @internal
 */
export interface MembraneOptions {
    /** The spacing of match marks along each seam, model length. */
    markSpacing: number;
    /** The family the panels run across (default: whichever gives fewer panels). */
    ruling?: 'u' | 'v';
    /** The seam to join panels with (default: the material's first). */
    seamType?: SeamType;
}

/**
 * One panel to cut.
 * @internal
 */
export interface MembranePanel {
    index: number;
    /** The band of the face it covers, in the family's parameter across the panels. */
    a0: number;
    a1: number;
    /** The compensated seam-line outline, counter-clockwise. */
    outline: Vector2[];
    /** The warp's direction in the panel's frame, radians from +x. */
    warpAngle: number;
    seams: PieceSeams;
    /** The cut path's extent along the warp and across it. */
    size: { along: number; across: number };
    fitsRoll: boolean;
    /** The strain once installed, in the material's axes. */
    installed: PieceMaterialStrain;
    /** Triangles of the panel in compression once installed (wrinkling). */
    compressed: number;
}

/**
 * A face patterned in a membrane material.
 * @internal
 */
export interface MembranePattern {
    faceId: string;
    materialId: string;
    ruling: 'u' | 'v';
    panels: MembranePanel[];
    /** The width of a panel's seam line that fits the roll: its width less the allowances and kerf. */
    usableWidth: number;
    /** The roll length the panels use, laid end to end with the warp along the roll. */
    rollLength: number;
    /** Panel area over the roll area used. */
    yield: number;
    /** No panel in compression or over a tension limit, and every panel on the roll. */
    withinLimits: boolean;
}

/** Rungs sampled along a band to read its width. */
const WIDTH_ROWS = 16;
/** Chords across a band per width reading. */
const WIDTH_CHORDS = 8;
/** Bisection steps for each panel's far edge. */
const EDGE_STEPS = 24;
/** The most panels a face is cut into. */
const MAX_PANELS = 256;
/** Times the panels are narrowed to fit the roll once laid flat. */
const FIT_ATTEMPTS = 4;
/** Extra narrowing, as a fraction of the overflow, so a refit lands inside the roll. */
const FIT_MARGIN = 0.5;
/** The fraction of a panel over which decompensation fades in from a fixed edge. */
const DECOMPENSATION_RAMP = 0.2;

type Param = (a: number, b: number) => Vector3;

/** The widest the band `[a0, a1]` is on the surface: the longest arc across it. */
function bandWidth(S: Param, a0: number, a1: number): number {
    let widest = 0;
    for (let j = 0; j <= WIDTH_ROWS; j++) {
        const b = j / WIDTH_ROWS;
        let arc = 0;
        let prev = S(a0, b);
        for (let k = 1; k <= WIDTH_CHORDS; k++) {
            const next = S(a0 + ((a1 - a0) * k) / WIDTH_CHORDS, b);
            arc += prev.distanceTo(next);
            prev = next;
        }
        widest = Math.max(widest, arc);
    }
    return widest;
}

/** Panel edges across the face, each panel as wide as `usable` allows; `null` past the cap. */
function panelEdges(S: Param, usable: number): number[] | null {
    const edges = [0];
    let a = 0;
    while (a < 1) {
        if (edges.length > MAX_PANELS) return null;
        if (bandWidth(S, a, 1) <= usable) { edges.push(1); break; }
        let lo = a, hi = 1;
        for (let i = 0; i < EDGE_STEPS; i++) {
            const mid = 0.5 * (lo + hi);
            if (bandWidth(S, a, mid) <= usable) lo = mid; else hi = mid;
        }
        if (!(lo > a)) return null;
        edges.push(lo);
        a = lo;
    }
    return edges;
}

/** A blend from 0 at a fixed edge to 1 a ramp's width inside it. */
function fade(x: number): number {
    return Math.min(1, Math.max(0, x) / DECOMPENSATION_RAMP);
}

function extent(loop: readonly Vector2[], angle: number): { along: number; across: number } {
    const c = libm.cos(angle), s = libm.sin(angle);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of loop) {
        const a = p.x * c + p.y * s, b = -p.x * s + p.y * c;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a);
        b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
    return { along: a1 - a0, across: b1 - b0 };
}

/**
 * `face` patterned in `material` (which must be cut from a roll), with
 * the caller's `options`. The reason, as a string, when it cannot be: the
 * material is not on a roll or has no such seam, the face is neither ruled
 * nor a patch, the roll is too narrow for the seams, or a panel cannot be
 * laid flat.
 * @internal
 */
export function membranePattern(face: Face, material: MaterialSpec, options: MembraneOptions): MembranePattern | FabricationRefusal {
    if (material.stock.form !== 'roll') return refuse('not-on-roll', sentences(say('membrane/not-on-roll', { material: material.id })));
    const seamOptions = seamOptionsFor(material, options.markSpacing, options.seamType);
    if (isRefusal(seamOptions)) return seamOptions;
    const allowance = typeof seamOptions.allowance === 'number' ? seamOptions.allowance : 0;
    let usableWidth = material.stock.width - 2 * allowance - material.kerf;
    if (!(usableWidth > 0)) return refuse('roll-too-narrow', sentences(say('membrane/roll-too-narrow#seams', { material: material.id })));
    // The width read on the surface is the widest arc across a panel; laid
    // flat, a panel's sides bow, and its extent across the warp can pass
    // the roll by a little. Narrow the panels by the overflow and cut again.
    let result: MembranePattern | FabricationRefusal = refuse('roll-too-narrow', sentences(say('membrane/roll-too-narrow', { material: material.id })));
    for (let attempt = 0; attempt < FIT_ATTEMPTS; attempt++) {
        result = cutPanels(face, material, options, seamOptions, usableWidth);
        if (isRefusal(result)) return result;
        const overflow = Math.max(0, ...result.panels.map((p) => p.size.across - material.stock.width));
        if (!(overflow > 0)) return result;
        usableWidth -= overflow * (1 + FIT_MARGIN);
        if (!(usableWidth > 0)) break;
    }
    return result;
}

function cutPanels(face: Face, material: MaterialSpec, options: MembraneOptions, seamOptions: SeamOptions, usableWidth: number): MembranePattern | FabricationRefusal {

    let best: { ruling: 'u' | 'v'; S: Param; edges: number[] } | null = null;
    for (const ruling of options.ruling ? [options.ruling] : (['u', 'v'] as const)) {
        const S = bandSurfaceMap(face, ruling);
        if (!S) continue;
        const edges = panelEdges(S, usableWidth);
        if (edges && (!best || edges.length < best.edges.length)) best = { ruling, S, edges };
    }
    if (!best) return refuse('cannot-cover', sentences(say('membrane/cannot-cover', { face: face.id, panels: MAX_PANELS })));
    const { S, edges, ruling } = best;
    const n = edges.length - 1;
    const comp = material.compensation ?? { along: 0, across: 0, decompensateFixedEdges: false };

    const raw: Array<{ a0: number; a1: number; flat: Vector2[]; space: Vector3[]; triangles: Array<[number, number, number]>; cols: number; rows: number; warpAngle: number }> = [];
    for (let k = 0; k < n; k++) {
        const a0 = edges[k], a1 = edges[k + 1];
        const seed = layBand(S, a0, a1, 4);
        if (!seed) return refuse('cannot-lay-flat', sentences(say('membrane/cannot-lay-flat', { face: face.id, panel: k + 1 })));
        const band = relaxedBand((s, t) => S(a0 + s * (a1 - a0), t), seed.p, seed.q);
        const warpAngle = libm.atan2(band.length.y, band.length.x);
        // Compensate about the panel's center, in the warp's frame.
        const center = band.flat.reduce((acc, p) => acc.add(p), new Vector2()).divideScalar(band.flat.length);
        const L = new Vector2(libm.cos(warpAngle), libm.sin(warpAngle));
        const W = new Vector2(-L.y, L.x);
        const flat = band.flat.map((p, v) => {
            const i = v % (band.cols + 1), j = Math.floor(v / (band.cols + 1));
            const s = i / band.cols, t = j / band.rows;
            let warp = comp.along, fill = comp.across;
            if (comp.decompensateFixedEdges) {
                // The panel ends (t = 0, 1) are on the face's edges: true width there.
                fill *= Math.min(fade(t), fade(1 - t));
                // The outer sides of the first and last panels: true length there.
                if (k === 0) warp *= fade(s);
                if (k === n - 1) warp *= fade(1 - s);
            }
            const d = p.clone().sub(center);
            return center.clone()
                .addScaledVector(L, d.dot(L) * (1 - warp))
                .addScaledVector(W, d.dot(W) * (1 - fill));
        });
        raw.push({ a0, a1, flat, space: band.space, triangles: band.triangles, cols: band.cols, rows: band.rows, warpAngle });
    }

    // Each panel's two long sides (s = 0 and s = 1, bottom to top), as gores.
    const gores = raw.map((r) => {
        const at = (i: number, j: number) => r.flat[j * (r.cols + 1) + i];
        const a0: Vector2[] = [], a1: Vector2[] = [];
        for (let j = 0; j <= r.rows; j++) { a0.push(at(0, j).clone()); a1.push(at(r.cols, j).clone()); }
        return { loop: [...a0, ...a1.slice().reverse()], strain: { relative: 0, absolute: 0 }, sides: { a0, a1 } };
    });
    const seams = goreSeams(face.id, gores, seamOptions);

    const panels: MembranePanel[] = raw.map((r, k) => {
        const installed = pieceMaterialStrain(r.flat, r.space, r.triangles, material, r.warpAngle);
        let compressed = 0;
        for (const u of installed.triangleUse) if (u === Infinity) compressed++;
        const outline = gores[k].loop;
        if (signedArea(outline) < 0) outline.reverse();
        const size = extent(seams[k].cutPath, r.warpAngle);
        const fitsRoll = size.across <= material.stock.width
            && (material.stock.form !== 'roll' || material.stock.length === undefined || size.along <= material.stock.length);
        return { index: k, a0: r.a0, a1: r.a1, outline, warpAngle: r.warpAngle, seams: seams[k], size, fitsRoll, installed, compressed };
    });
    const area = panels.reduce((a, p) => a + Math.abs(signedArea(p.outline)), 0);
    const rollLength = panels.reduce((a, p) => a + p.size.along, 0);
    const withinLimits = panels.every((p) => p.fitsRoll && p.compressed === 0 && p.installed.use.worst <= 1);
    return {
        faceId: face.id, materialId: material.id, ruling, panels, usableWidth, rollLength,
        yield: rollLength > 0 ? area / (material.stock.width * rollLength) : 0,
        withinLimits,
    };
}
