/**
 * ADR-108 K4 (D6) — the EAGER half of the `patch-intersection` edge (the
 * curve a grid-kind surface shares with another surface; the evaluator is
 * `PatchIntersectionEdge.ts`, in the developed-arc chunk).
 *
 * The curve stores its chart's node points, each ON the curve, so the
 * polyline through them is a coarser reading of it; the samplers in
 * `EdgeTessellation.ts` use it until the evaluator has loaded, as they do
 * a `surface-intersection` edge's.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { PatchIntersectionCurve } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';

/**
 * The lazily-loaded implementation.
 * @internal
 */
export interface PatchIntersectionImpl {
    /** The edge from its `t = 0` end to its `t = 1` end, within `maxDeviation` of the true curve. */
    polyline(curve: PatchIntersectionCurve, maxDeviation: number): Vector3[];
    /** Points at curve parameters `ts ∈ [0, 1]` (uniform across the chart's spans). */
    pointsAt(curve: PatchIntersectionCurve, ts: readonly number[]): Vector3[];
    /**
     * `pointsAt` for one `t` at a time, the curve prepared once: for a
     * reader that asks many points of a curve it does not change in the
     * meantime (a nearest-point search). Read and drop; never keep it.
     */
    evaluator(curve: PatchIntersectionCurve): (t: number) => Vector3;
    /**
     * The curve's points at `i / n` for `i = 0 … n`, as `pointsAt` gives
     * them, solved once per curve (until it changes) and shared: read only.
     */
    uniformSamples(curve: PatchIntersectionCurve, n: number): readonly Vector3[];
    /**
     * Does `p` stand farther than `tol` from every point of the curve?
     * `true` only where it cannot come within `tol` (told off a dense
     * polyline of the curve widened by how far the curve leaves it), so
     * the nearest-point search need not run.
     */
    clearOf(curve: PatchIntersectionCurve, p: Vector3, tol: number): boolean;
    /**
     * A box `[x0, y0, z0, x1, y1, z1]` holding every point of the stretch
     * `[t0, t1]` (`0 ≤ t0 ≤ t1 ≤ 1`): the same dense polyline and reach as
     * {@link clearOf}, over the segments the stretch runs along.
     */
    boxOver(curve: PatchIntersectionCurve, t0: number, t1: number): Float64Array;
    /** `d/dt` of `pointsAt` at `t`, from the solve (not differenced). */
    tangentAt(curve: PatchIntersectionCurve, t: number): Vector3;
    /** Validator rule 28. */
    validate(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[];
    /** The stretch `[t0, t1]` as a curve of its own (a split's two pieces). */
    slice(
        curve: PatchIntersectionCurve, t0: number, t1: number, ends?: readonly [Vector3 | null, Vector3 | null],
        endBands?: readonly [number, number],
    ): PatchIntersectionCurve | null;
    /** The curve parameter of the point of the curve nearest `p`. */
    nearestParam(curve: PatchIntersectionCurve, p: Vector3): { t: number; distance: number };
}

/** The loaded implementation, or `null` (and the load started).
 * @internal */
export function patchIntersectionImplOrNull(): PatchIntersectionImpl | null {
    return developedArcImplOrNull()?.patchIntersection ?? null;
}

/**
 * The coarse reading at curve parameters `ts`: linear between the chart's
 * node points. Used only until the evaluator has loaded.
 * @internal
 */
function patchIntersectionCoarseAt(curve: PatchIntersectionCurve, ts: readonly number[]): Vector3[] {
    const pts = curve.points;
    const spans = pts.length - 1;
    if (spans < 1) return ts.map(() => pts[0].clone());
    return ts.map((t) => {
        const x = Math.min(1, Math.max(0, t)) * spans;
        const k = Math.min(spans - 1, Math.floor(x));
        return pts[k].clone().lerp(pts[k + 1], x - k);
    });
}

/**
 * Validator rule 28 entry point. Free for a mesh with no such edge;
 * reports rather than passes one it cannot check yet.
 * @internal
 */
export function checkPatchIntersectionEdges(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[] {
    for (const [id, h] of mesh.halfEdges) {
        if (h.curve.type !== 'patch-intersection') continue;
        const impl = patchIntersectionImplOrNull();
        return impl ? impl.validate(mesh, lentVertexTubes) : [`HalfEdge ${id}: patch-intersection evaluator not loaded`];
    }
    return [];
}

/**
 * ADR-108 K4 — points of a `patch-intersection` half-edge at parameters
 * measured from ITS origin, as `sampleSurfaceIntersection` (EdgeTessellation).
 * @internal
 */
export function samplePatchIntersection(
    he: HalfEdge, origin: Vector3, dest: Vector3, params: readonly number[],
): Vector3[] {
    const curve = he.curve;
    if (curve.type !== 'patch-intersection') return [];
    const first = curve.points[0];
    const forward = !first || first.distanceToSquared(origin) <= first.distanceToSquared(dest);
    const ts = forward ? params : params.map((u) => 1 - u);
    const impl = patchIntersectionImplOrNull();
    return impl ? impl.pointsAt(curve, ts) : patchIntersectionCoarseAt(curve, ts);
}
