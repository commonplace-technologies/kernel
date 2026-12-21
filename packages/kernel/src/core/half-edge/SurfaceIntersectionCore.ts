/**
 * ADR-106 Phase 2 — the EAGER half of the `surface-intersection` edge.
 *
 * The evaluator (`SurfaceIntersectionEdge.ts`, over
 * `math/RuledRuledIntersection.ts`) rides in the developed-arc chunk, off
 * first paint. What stays eager is what an ordinary document needs to be
 * read and drawn without it:
 *
 *  - the chart's own nodes as 3D points. Each node is ON the curve (it is
 *    `S₀(u, v)` at a stored `(u, v)`), so the polyline through them is a
 *    valid, coarser reading of the edge. The samplers in
 *    `EdgeTessellation.ts` return it until the evaluator has loaded, and
 *    refine between nodes once it has;
 *  - the lookup of the lazy implementation, and the validator's entry
 *    point (rule 37), which reports an edge it cannot check yet instead
 *    of passing it.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { editLane } from './EditLane';

/**
 * The lazily-loaded implementation.
 * @internal
 */
export interface SurfaceIntersectionImpl {
    /** The edge from its `t = 0` end to its `t = 1` end, within `maxDeviation` of the true curve. */
    polyline(curve: SurfaceIntersectionCurve, maxDeviation: number): Vector3[];
    /**
     * Points at curve parameters `ts ∈ [0, 1]` (uniform across the chart's
     * spans). A span that will not solve at a parameter reads as its chord
     * there, and `onMiss` is called.
     */
    pointsAt(curve: SurfaceIntersectionCurve, ts: readonly number[], onMiss?: () => void): Vector3[];
    /** Validator rule 37. */
    validate(mesh: HalfEdgeMesh): string[];
    /**
     * The stretch `[t0, t1]` (`0 ≤ t0 < t1 ≤ 1`) as a curve of its own, on the
     * same two surfaces: the chart's nodes inside the stretch, and the two
     * end points solved onto both surfaces. `null` when an end cannot be
     * solved, or the stretch is empty (ADR-108 K7). `ends`, when given,
     * are the points the two ends must be (a split's vertex): their
     * parameters are read off both surfaces. An end inside a seam span
     * (two copies of one point) is at the copy nearer it, so a split
     * there (`[0, t]` and `[t, 1]`, ADR-106 Phase 5) cuts at that copy and
     * each piece keeps its spans' `hold`.
     */
    slice(
        curve: SurfaceIntersectionCurve, t0: number, t1: number, ends?: readonly [Vector3 | null, Vector3 | null],
    ): SurfaceIntersectionCurve | null;
    /** The curve parameter of the point of the curve nearest `p`. */
    nearestParam(curve: SurfaceIntersectionCurve, p: Vector3): { t: number; distance: number };
}

/** The loaded implementation, or `null` (and the load started).
 * @internal */
export function surfaceIntersectionImplOrNull(): SurfaceIntersectionImpl | null {
    return developedArcImplOrNull()?.surfaceIntersection ?? null;
}

/**
 * What the evaluator has worked out for a curve object (its prepared
 * pair and node points). Kept here so that a caller which moves a
 * curve's surfaces in place can drop it ({@link forgetSurfaceIntersection}).
 * @internal
 */
export const surfaceIntersectionCache = new WeakMap<SurfaceIntersectionCurve, unknown>();

/**
 * Call after changing a curve's `surfaces`, `nodes` or `hold` in place.
 * @internal
 */
export function forgetSurfaceIntersection(curve: SurfaceIntersectionCurve): void {
    surfaceIntersectionCache.delete(curve);
}

/**
 * The chart's nodes as points, `t = 0` end first: `S₀(u, v)` per node.
 * @internal
 */
export function surfaceIntersectionNodePoints(curve: SurfaceIntersectionCurve): Vector3[] {
    return curve.nodes.map((n) => nodePoint(curve, n));
}

function nodePoint(curve: SurfaceIntersectionCurve, [u, v]: readonly number[]): Vector3 {
    const { railA, railB } = curve.surfaces[0];
    return editLane().railPoint(railA, u).multiplyScalar(1 - v).addScaledVector(editLane().railPoint(railB, u), v);
}

/**
 * Node `k` of the chart as a 3D point (one entry of
 * {@link surfaceIntersectionNodePoints}, without reading the others);
 * `undefined` past the last node.
 * @internal
 */
export function surfaceIntersectionNodePoint(curve: SurfaceIntersectionCurve, k: number): Vector3 | undefined {
    const n = curve.nodes[k];
    return n ? nodePoint(curve, n) : undefined;
}

/**
 * The coarse reading at curve parameters `ts`: linear between the
 * chart's nodes. Used only until the evaluator has loaded.
 * @internal
 */
export function surfaceIntersectionCoarseAt(curve: SurfaceIntersectionCurve, ts: readonly number[]): Vector3[] {
    const pts = surfaceIntersectionNodePoints(curve);
    const spans = pts.length - 1;
    if (spans < 1) return ts.map(() => (pts[0] ?? new Vector3()).clone());
    return ts.map((t) => {
        const x = Math.min(1, Math.max(0, t)) * spans;
        const k = Math.min(spans - 1, Math.floor(x));
        return pts[k].clone().lerp(pts[k + 1], x - k);
    });
}

/** Does the mesh carry a `surface-intersection` edge? O(E), no allocation.
 * @internal */
export function meshHasSurfaceIntersection(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (h.curve.type === 'surface-intersection') return true;
    return false;
}

/**
 * Validator rule 37 entry point. Free for a mesh with no such edge;
 * reports rather than passes one it cannot check yet.
 * @internal
 */
export function checkSurfaceIntersectionEdges(mesh: HalfEdgeMesh): string[] {
    for (const [id, h] of mesh.halfEdges) {
        if (h.curve.type !== 'surface-intersection') continue;
        const impl = surfaceIntersectionImplOrNull();
        return impl ? impl.validate(mesh) : [`HalfEdge ${id}: surface-intersection evaluator not loaded`];
    }
    return [];
}

/**
 * `params`, even in the curve's own parameter, over the curve less the
 * seam spans at its ends. A seam span joins two copies of one point;
 * inside the curve it is where the curve crosses a closed band's seam,
 * and a face across the seam reads both copies. At an end it crosses
 * nothing: the curve ends on the seam, and an even share of the samples
 * there is a run of copies of the end point, each read on the far side
 * of the seam from the face it bounds (fuzz hunt bucket d51db0e2ea).
 * Applied to the curve's own parameter (after the walk's direction), so
 * the half-edge across reads the same points, reversed.
 */
function evenOffEndSeams(curve: SurfaceIntersectionCurve, params: readonly number[]): number[] {
    const spans = curve.nodes.length - 1;
    let lo = 0, hi = spans;
    while (lo < hi && curve.hold[lo] === 'seam') lo++;
    while (hi > lo && curve.hold[hi - 1] === 'seam') hi--;
    if (hi === lo || hi - lo === spans) return [...params];
    return params.map((t) => (lo + Math.min(1, Math.max(0, t)) * (hi - lo)) / spans);
}

/**
 * ADR-106 — points of a `surface-intersection` half-edge at parameters
 * measured from ITS origin (`0`) to its destination (`1`). The shared
 * curve runs from its first chart node; a half-edge whose origin is the
 * other end reads it at `1 − u`. `offSeams`: even off the seam spans at
 * its ends (`evenOffEndSeams`).
 * @internal
 */
export function sampleSurfaceIntersection(
    he: HalfEdge, origin: Vector3, dest: Vector3, params: readonly number[], offSeams = false,
): Vector3[] {
    const curve = he.curve;
    if (curve.type !== 'surface-intersection') return [];
    const first = surfaceIntersectionNodePoint(curve, 0);
    const forward = !first || first.distanceToSquared(origin) <= first.distanceToSquared(dest);
    const along = forward ? params : params.map((u) => 1 - u);
    const ts = offSeams ? evenOffEndSeams(curve, along) : along;
    const impl = surfaceIntersectionImplOrNull();
    return impl ? impl.pointsAt(curve, ts) : surfaceIntersectionCoarseAt(curve, ts);
}
