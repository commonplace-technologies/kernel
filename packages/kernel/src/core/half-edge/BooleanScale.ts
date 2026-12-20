/**
 * The BSP Boolean's one length band, scaled to its operands.
 *
 * The BSP pipeline (tessellation chord, splitter-plane band, the soup's
 * weld, the crack zip, the coplanar resolve) reads one length:
 * `TOLERANCES.booleanTessellationChord`, 1e-6. As an absolute value it is
 * 1e-8 of a 100-unit part but 1.4e-5 of a 7-centimeter part modeled in
 * meters: there the weld swallows real features of the tessellated
 * curves, cracks open, and a union a 100× copy of the same part takes is
 * refused as an open result (DeepCAD corpus, 2026-11-11).
 *
 * {@link withBooleanScale} runs one Boolean with the band scaled to the
 * operands: `booleanTessellationChord × min(1, L)`, `L` the diameter of
 * the operands' vertices (the same in every frame). A part of diagonal 1 or more keeps the band it
 * always had (never looser); a smaller one gets the same band relative to
 * its size, which is the basis's linear resolution
 * (`LINEAR_REL` × diagonal, ADR-083) at that size. Outside a
 * Boolean the band is the table's value.
 *
 * Whatever the size, the band is never finer than the coordinates can
 * hold: at least `BOOLEAN_BAND_COORDINATE_REL` × the largest coordinate
 * magnitude of either operand (ADR-133 D6). A millimeter part at a
 * northing of 3e7 m has a size band of 1.7e-9, under the 3.7e-9 between
 * one double and the next there; a point a plane cut computes is
 * rounded by more than the band, the tree reads it off its own plane,
 * and the result came out open.
 *
 * The band of the Boolean running now is a call-scoped context
 * ({@link BooleanBand}, set by {@link withBooleanBand} and restored however
 * its function ends), never a module scale a nested Boolean inherits: each
 * Boolean takes the band of its own operands, so a site Boolean run inside
 * a detail's, or a detail's inside a site's, keeps its own. A lazy BSP
 * tree keeps the band it was made under (`LazyBspTree.ts`), and the
 * approximation-band retry passes its band in rather than leaning on
 * nesting (`OperandRepair.ts`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import { pointSetDiameter } from '../math/PointSetDiameter';
import { edgePoints } from '../math/FaceLoopPoints';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { contextLinearTolerance } from '../math/ScaleRelativeTolerance';
import { getLinearRel } from './useExactTopology';
import { toleranceContext } from '../ToleranceContext';
import { largestTolerance } from './ToleranceOps';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { BOOLEAN_BAND_COORDINATE_REL } from '../math/tolerances/halfEdge';

/**
 * The BSP band of one Boolean: the chord band (a length) and the zero of
 * a triangle's `|cross|` (an area). Immutable; one per Boolean.
 * @internal
 */
export interface BooleanBand {
    /** `booleanTessellationChord` × the operands' factor: a length. */
    readonly chord: number;
    /** `zeroVectorLength` × the factor squared: an area, since `|cross|` is twice one. */
    readonly zeroCross: number;
}

/** The band for a scale factor. */
function bandFor(factor: number): BooleanBand {
    return Object.freeze({ chord: TOLERANCES.booleanTessellationChord * factor, zeroCross: TOLERANCES.zeroVectorLength * factor * factor });
}

/** The band outside any Boolean: the table's values. */
const UNSCALED: BooleanBand = bandFor(1);

/** The band of the Boolean running now ({@link withBooleanBand}); {@link UNSCALED} outside one. */
let running: BooleanBand = UNSCALED;

/**
 * The band of the Boolean running now, to keep for work done later under
 * it (a lazy tree's nodes).
 * @internal
 */
export function currentBooleanBand(): BooleanBand {
    return running;
}

/**
 * Run `fn` with `band` as the running Boolean's band, and the band before
 * it back however `fn` ends.
 * @internal
 */
export function withBooleanBand<T>(band: BooleanBand, fn: () => T): T {
    const before = running;
    running = band;
    try {
        return fn();
    } finally {
        running = before;
    }
}

/**
 * The BSP band now: `booleanTessellationChord`, scaled by the running
 * Boolean's operands (see the module header). A length.
 * @internal
 */
export function booleanChord(): number {
    return running.chord;
}

/**
 * The weld of the BSP soup for operands `a` and `b`: the band, or the
 * largest tolerance of an edge or vertex of either where that is wider
 * (ADR-126 D7). Two faces at a tolerant edge are tessellated each on its
 * own surface; their rims stand up to that tolerance apart.
 * @internal
 */
export function bspWeld(a: HalfEdgeMesh, b: HalfEdgeMesh): number {
    return Math.max(booleanChord(), largestTolerance([a, b]));
}

/**
 * The floor on `|cross|` (twice a triangle's area, a squared length) below
 * which the BSP pipeline reads a triangle as having no area:
 * `TOLERANCES.zeroVectorLength` scaled by the square of the running
 * Boolean's factor, since an area scales with the square of a length.
 * Absolute, it dropped the sliver triangles along the rim of a
 * 0.5 mm curved wall (three nearly collinear rim samples a few microns
 * apart, `|cross|` about 1e-16) whose 100× copy it kept, and the
 * operand's own tessellation came out open (2026-11-11).
 * @internal
 */
export function booleanZeroCross(): number {
    return running.zeroCross;
}

/**
 * The band's scale for operands of diameter `L`:
 * `min(1, L)`; 1 for an empty or degenerate set.
 * @internal
 */
function booleanScaleFactor(diagonal: number): number {
    return diagonal > 0 && Number.isFinite(diagonal) ? Math.min(1, diagonal) : 1;
}

/**
 * The factor that keeps the band at the coordinates' resolution
 * (ADR-133 D6): the band it gives is `BOOLEAN_BAND_COORDINATE_REL` ×
 * `magnitude`, the largest coordinate magnitude of the operands. Zero
 * for an empty or degenerate set.
 * @internal
 */
function coordinateFloorFactor(magnitude: number): number {
    return magnitude > 0 && Number.isFinite(magnitude)
        ? (BOOLEAN_BAND_COORDINATE_REL * magnitude) / TOLERANCES.booleanTessellationChord
        : 0;
}

/** Every vertex position of `meshes`. */
function* positionsOf(meshes: readonly HalfEdgeMesh[]): Generator<Vector3> {
    for (const m of meshes) for (const v of m.vertices.values()) yield v.position;
}

/**
 * The size of `meshes` for their weld: the diameter of their vertices
 * ({@link pointSetDiameter}, the largest distance between two of them),
 * so the same in every frame, and the same length `scaleFor` gives every
 * other band. For a box it is the box's diagonal. The diagonal of the
 * axis-aligned box it first replaced grows by up to √3 as the operands
 * turn: a turned pair welded an edge in one frame and kept it in another
 * (the frame hunt's turned-operand finds; a faceted 183-face operand,
 * 6.4e-6 against 6e-6).
 * @internal
 */
export function rigidSpan(meshes: readonly HalfEdgeMesh[]): number {
    return pointSetDiameter(positionsOf(meshes));
}

/**
 * The size of `meshes` with their curved edges' bulge, the same in every
 * frame: the diameter ({@link pointSetDiameter}) of the corners and of
 * {@link SPAN_EDGE_SAMPLES} points along each curved edge, at fixed
 * parameters, so a rigid motion moves them with the edge. {@link rigidSpan}
 * reads the corners alone, which a cylinder raised from a circle (its
 * corners on its seam) makes a segment. A flat or ruled face lies in the
 * hull of its edges. The axis-aligned box of the faces' bounds this
 * replaces grew by up to √3 as the operands turned, so a band scaled by it
 * widened with the frame (the tolerance review of 2026-12-16).
 * @internal
 */
export function shapeSpan(meshes: readonly HalfEdgeMesh[]): number {
    const points: Vector3[] = [...positionsOf(meshes)];
    for (const m of meshes) {
        for (const h of m.halfEdges.values()) {
            // One half of each edge: the twin's samples are the same points.
            if (h.curve.type === 'line' || (h.twin && h.twin.id < h.id)) continue;
            points.push(...edgePoints(h, SPAN_EDGE_SAMPLES).slice(1));
        }
    }
    return pointSetDiameter(points);
}

/** Points {@link shapeSpan} reads inside a curved edge: a circle's diameter to within 2%. */
const SPAN_EDGE_SAMPLES = 15;

/** The diameter of `meshes`' vertices, and their largest coordinate magnitude. */
function jointExtent(meshes: readonly HalfEdgeMesh[]): { diagonal: number; magnitude: number } {
    let magnitude = 0;
    for (const p of positionsOf(meshes)) {
        const a = Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
        if (a > magnitude) magnitude = a;
    }
    return { diagonal: rigidSpan(meshes), magnitude };
}

/**
 * The band of a Boolean on `meshes` (see the module header): scaled to
 * their diameter, and never under their coordinates' resolution
 * ({@link coordinateFloorFactor}).
 * @internal
 */
export function booleanBandFor(meshes: readonly HalfEdgeMesh[]): BooleanBand {
    const { diagonal, magnitude } = jointExtent(meshes);
    return bandFor(Math.max(booleanScaleFactor(diagonal), coordinateFloorFactor(magnitude)));
}

/**
 * Run `fn` with the band of a Boolean on `meshes` ({@link booleanBandFor}).
 * A nested call takes its own operands' band, and the outer band is back
 * when it ends.
 * @internal
 */
export function withBooleanScale<T>(meshes: readonly HalfEdgeMesh[], fn: () => T): T {
    return withBooleanBand(booleanBandFor(meshes), fn);
}

/**
 * The band at the basis's approximation resolution for `meshes`
 * (`APPROXIMATION_REL` × the diameter of their vertices), or their
 * scaled band where that is wider. For a retry of a Boolean the scaled
 * band could not close: a mesh read from a file with faces a few
 * millionths of its size across (Thingi10K 110796, 103283, 363052,
 * 929556) cracks at the finer band and closes at this one, which is the
 * resolution the kernel states its approximations to anyway.
 * @internal
 */
export function approximationBandFor(meshes: readonly HalfEdgeMesh[]): BooleanBand {
    const { diagonal, magnitude } = jointExtent(meshes);
    return bandFor(Math.max(booleanScaleFactor(diagonal), coordinateFloorFactor(magnitude), (APPROXIMATION_REL * diagonal) / TOLERANCES.booleanTessellationChord));
}

/**
 * A planar loop's unit normal by Newell's method (the area-weighted sum of
 * edge cross products, robust to non-planar drift), or `null` when the
 * loop is narrower than the band: `|N|` is twice the area, so
 * `|N| / extent` is about twice its width. An absolute area floor
 * (`zeroVectorLength`, 1e-6 squared units) dropped whole faces of a
 * centimeter part in meters, a 0.75 × 0.1 mm rib end among them.
 * @internal
 */
export function planarLoopNormal(points: readonly Vector3[]): Vector3 | null {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    const extent = pointSetDiameter(points);
    return n.length() > booleanChord() * extent ? n.normalize() : null;
}

/**
 * How many welds an edge must be long for a Boolean's weld to keep it.
 * The imprint drops a straight piece no longer than two bands as a point
 * (`ImprintTubes.dropPointPieces`); a cut across a face that narrow is a
 * piece about as long, so a weld is kept to a quarter of the edge: twice
 * what the drop needs.
 */
const FEATURE_WELDS = 4;

/**
 * The weld for a Boolean on `meshes`: `joint`, the weld of their joint
 * box, unless an operand holds an edge that `joint` would drop as a point
 * (no longer than two joint welds) and its own weld, read off its own box,
 * resolves (longer than that weld). Then the weld is a
 * {@link FEATURE_WELDS}th of the shortest such edge. Each operand was built
 * in its own Context, at its own weld, and the other operand's size does
 * not take its features away; an edge under its own weld was never one.
 *
 * Verb soak seed 3, 2026-11-28: Offset Wall 2e-6 thick, built at
 * its box's weld of 1.4e-6, united with a solid whose joint box welds at
 * 4.3e-6. The wall's faces cross the solid's face 2.3e-6 apart: at the
 * joint weld that face took one seam for the two (`imprint:unpartnered`),
 * and at any weld over 1.15e-6 the cuts across the wall's ends are points,
 * and which solid the wall's ends fall in depends on the operand order.
 */
function finestOperandWeld(meshes: readonly HalfEdgeMesh[], joint: number): number {
    const reach = 2 * joint;
    let shortest = Infinity;
    for (const m of meshes) {
        const span = rigidSpan([m]);
        if (!(span > 0)) continue;
        const own = contextLinearTolerance(span, joint, getLinearRel());
        for (const h of m.halfEdges.values()) {
            const from = h.twin?.vertex;
            if (!from || from === h.vertex) continue;
            const length = from.position.distanceTo(h.vertex.position);
            if (length > own && length < reach && length < shortest) shortest = length;
        }
    }
    return Math.min(joint, shortest / FEATURE_WELDS);
}

/** The widest trim tube a retry welds at, as a fraction of the operands' diameter. */
const TRIM_WELD_MAX_REL = 100 * APPROXIMATION_REL;

/**
 * `fn` again at the weld the operands' trims were written to, when the
 * weld in force is finer than that: their widest trim tube
 * (`paramTrim.tolerance`), up to {@link TRIM_WELD_MAX_REL} of their
 * diameter. `null` when there is no such weld (operands built in the
 * kernel carry no trim tube; a weld set by hand is kept), or `fn` does not
 * `succeed` at it. For an exact Boolean that refused: an imported part
 * cut at a weld finer than its trims is imprinted inside the trim tubes,
 * and the slivers between cuts a tube apart sew one way or another as the
 * weld moves by a few percent (ABC 00074482: trims to 7.9e-7 on a part
 * 0.029 across, welded at 2.9e-8). Only a refusal is read again, so an
 * answer at the operands' own weld never changes.
 * @internal
 */
export function retryAtTrimWeld<T>(meshes: readonly HalfEdgeMesh[], fn: () => T, succeed: (r: T) => boolean): T | null {
    if (toleranceContext.linearSet && !toleranceContext.linearScoped) return null;
    let tube = 0;
    for (const m of meshes) {
        for (const h of m.halfEdges.values()) {
            const t = h.paramTrim?.tolerance;
            if (t !== undefined && t > tube) tube = t;
        }
    }
    const weld = Math.min(tube, TRIM_WELD_MAX_REL * rigidSpan(meshes));
    if (!(weld > toleranceContext.linear)) return null;
    const r = toleranceContext.withLinear(weld, fn);
    return succeed(r) ? r : null;
}

/**
 * Run `fn` with a weld for `meshes` when nothing has set one: an operation
 * whose operands are in hand has a model size, so the legacy 1e-4 (which
 * stands for "no size yet") does not apply to it. The weld is what
 * the host's tolerance auto-scale would set for a Context holding them
 * (`linearRel` × the diameter of their vertices), in scope for this
 * call alone (`ToleranceContext.withLinear`): the Context's setting is
 * never written, so it is as it was however `fn` ends. A weld already set (by the auto-scale or by hand)
 * is kept; one an outer operation set is replaced for the inner one's
 * operands and put back after it. A Boolean on a 7-centimeter part with no weld set welded at
 * 1e-4, a seventh of a millimeter, and refused cuts a 100× copy of the
 * part takes (DeepCAD corpus, 2026-11-11). An operand with an edge the
 * joint weld would not resolve keeps its own, finer weld
 * ({@link finestOperandWeld}). Kept here, off first paint.
 * @internal
 */
export function withOperandWeld<T>(meshes: readonly HalfEdgeMesh[], fn: () => T): T {
    const weld = operandWelds(meshes);
    if (!weld) return fn();
    // The operation's own weld, in scope for this call only: the Context's
    // setting is not written (`ToleranceContext.withLinear`).
    return toleranceContext.withLinear(weld.own, fn);
}

/**
 * `fn` again at the weld of the operands' joint box, when
 * {@link withOperandWeld} welded finer than that for an operand's short
 * edge ({@link finestOperandWeld}), and `fn` did not `succeed` at the finer
 * weld. `weld` is {@link operandWelds}, read before that weld was set.
 * `null` when there is no such weld or `fn` does not succeed at it.
 * The short edge may be no feature but the trace of an earlier Boolean
 * at the joint weld: a box corner 7e-7 past a cylinder's end, cut away,
 * leaves pieces 2e-6 to 5e-6 long whose corners lie up to that weld
 * apart, and a Boolean of the result with the same cylinder, welded at a
 * quarter of the shortest, could pair none of its seams there, in any
 * frame (fuzz hunt fb9ff3ce53: the fallback then answered by frame). Only
 * a refusal is read again, so an answer at the finer weld never changes.
 * @internal
 */
export function retryAtJointWeld<T>(weld: OperandWelds | null, fn: () => T, succeed: (r: T) => boolean): T | null {
    if (!weld || !(weld.joint > weld.own)) return null;
    const r = toleranceContext.withLinear(weld.joint, fn);
    return succeed(r) ? r : null;
}

/**
 * The welds {@link withOperandWeld} reads for a Boolean's operands.
 * @internal
 */
export interface OperandWelds {
    /** The weld of the operands' joint box. */
    readonly joint: number;
    /** The weld it sets: `joint`, or finer for an operand's short edge (`finestOperandWeld`). */
    readonly own: number;
}

/**
 * The welds {@link withOperandWeld} reads for `meshes`, or `null` when it
 * sets none (a weld set by hand or by the auto-scale is kept).
 * @internal
 */
export function operandWelds(meshes: readonly HalfEdgeMesh[]): OperandWelds | null {
    // A weld set by hand or by the auto-scale from the whole model's size
    // is a ceiling (local tolerance, ADR-083 D2): operands smaller than
    // the model weld at their own size. One an outer operation set for
    // its own operands is not this operation's.
    const ceiling = toleranceContext.linearSet && !toleranceContext.linearScoped ? toleranceContext.linear : Infinity;
    const span = rigidSpan(meshes);
    if (!(span > 0)) return null;
    const joint = Math.min(ceiling, contextLinearTolerance(span, toleranceContext.linear, getLinearRel()));
    const own = finestOperandWeld(meshes, joint);
    return own === ceiling ? null : { joint, own };
}
