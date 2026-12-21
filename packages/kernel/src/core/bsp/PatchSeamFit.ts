/**
 * ADR-108 K4 (D6) — a run of chords the Boolean left between a re-fitted
 * grid-kind face and the face across it, written as the curve the two
 * surfaces share: a `patch-intersection` edge whose chart is the run's own
 * vertices, each on both surfaces (the re-fit put it there). The face
 * across is flat (its plane stands as flat rails over the run, as ADR-106
 * Q4 writes a plane's cut of a rail wall), or another re-fitted curved
 * face (its rail pair, or its grid surface, by value).
 *
 * Each span is checked before the curve is written: at {@link SPAN_CHECKS}
 * points the evaluator must find the curve within a facet's reach of the
 * span's chord and moving forward along it. A run that fails keeps its
 * chords (the caller reports it). Lazy (the BSP chunk).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { PatchIntersectionCurve, PatchIntersectionSurface } from '../half-edge/EdgeCurve';
import { PATCH_INTERSECTION_IMPL, patchIntersectionSurfaceEval } from '../half-edge/PatchIntersectionEdge';
import { projectToSurface } from '../math/CurveSurfaceSolve';
import { cloneGridSurface } from '../math/GridSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import type { RailPairValue } from '../math/RailPairSurface';
import { cloneRailPair } from '../math/RailPairSurface';
import { CUT_VERTEX_SNAP_REL } from '../math/tolerances/other';

const SPAN_CHECKS = 8;
/** A cut vertex is within a chord's sagitta of the surface (as the re-fit's reach). */
const REACH_REL = CUT_VERTEX_SNAP_REL;

/** A by-value copy of a surface of the curve.
 * @internal */
export function clonePatchIntersectionSurface(s: PatchIntersectionSurface): PatchIntersectionSurface {
    if ('grid' in s) return { grid: cloneGridSurface(s.grid) };
    const r: RailPairValue = s.rails;
    return { rails: cloneRailPair(r) };
}

/**
 * The `patch-intersection` edge through `pts` (the run's vertices, in
 * order), on `mine` and `theirs`; `undefined` when a point is not on both
 * surfaces or a span cannot be followed.
 * @internal
 */
export function fitPatchSeam(
    mine: PatchIntersectionSurface,
    theirs: PatchIntersectionSurface,
    pts: readonly Vector3[],
): PatchIntersectionCurve | undefined {
    if (pts.length < 2) return undefined;
    const A = patchIntersectionSurfaceEval(mine), B = patchIntersectionSurfaceEval(theirs);
    const scale = Math.max(A.scale, B.scale);
    const tol = TOLERANCES.railSurfaceIncidenceRel * (scale + pts[0].length());
    const nodes: Array<[number, number, number, number]> = [];
    let sa: { u: number; v: number } | undefined, sb: { u: number; v: number } | undefined;
    for (const p of pts) {
        const a = projectToSurface(A, p, sa), b = projectToSurface(B, p, sb);
        if (!(a.dist <= 10 * tol) || !(b.dist <= 10 * tol)) return undefined;
        nodes.push([a.u, a.v, b.u, b.v]);
        sa = { u: a.u, v: a.v };
        sb = { u: b.u, v: b.v };
    }
    const curve: PatchIntersectionCurve = {
        type: 'patch-intersection',
        surfaces: [clonePatchIntersectionSurface(mine), clonePatchIntersectionSurface(theirs)],
        nodes,
        points: pts.map((p) => p.clone()),
    };
    // Every span by its chord, and forward along it.
    const spans = nodes.length - 1;
    const reach = REACH_REL * scale;
    const ts: number[] = [];
    for (let k = 0; k < spans; k++) for (let i = 1; i < SPAN_CHECKS; i++) ts.push((k + i / SPAN_CHECKS) / spans);
    const at = PATCH_INTERSECTION_IMPL.pointsAt(curve, ts);
    let n = 0;
    for (let k = 0; k < spans; k++) {
        const p0 = pts[k], p1 = pts[k + 1];
        const along = new Vector3().subVectors(p1, p0);
        const slack = 1e3 * tol * along.length();
        let last = -slack;
        for (let i = 1; i < SPAN_CHECKS; i++, n++) {
            const q = at[n];
            const t = i / SPAN_CHECKS;
            if (q.distanceTo(new Vector3().lerpVectors(p0, p1, t)) > reach) return undefined;
            const x = new Vector3().subVectors(q, p0).dot(along);
            if (x < last - slack) return undefined;
            last = Math.max(last, x);
        }
        if (last > along.lengthSq() + slack) return undefined;
    }
    return curve;
}
