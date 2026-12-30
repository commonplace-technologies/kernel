/**
 * The edge a carried sheet edge joins again (`carryAttachedSheets` in
 * `RadialEdgeOps.ts`).
 *
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';

/**
 * Of `targets`, the half-edge whose two ends lie within `tol` of `a` and
 * `b` (either way round), the nearest where several do: the sum of its
 * ends' distances least. A Boolean's result can hold two such edges a
 * hair apart (a sliver a push of 1e-6 left beside a corner): the first
 * one found moved the sheet's ends 1e-6 onto the far one, off its own
 * arcs (fuzz hunt bucket 2f572970a6, run 107). `undefined` when none.
 * @internal
 */
export function nearestEdgeBetween(targets: readonly HalfEdge[], a: Vector3, b: Vector3, tol: number): HalfEdge | undefined {
    let best: HalfEdge | undefined, bestGap = Infinity;
    for (const t of targets) {
        const p = t.twin!.vertex.position, q = t.vertex.position;
        const ab = p.distanceTo(a) <= tol && q.distanceTo(b) <= tol ? p.distanceTo(a) + q.distanceTo(b) : Infinity;
        const ba = p.distanceTo(b) <= tol && q.distanceTo(a) <= tol ? p.distanceTo(b) + q.distanceTo(a) : Infinity;
        const gap = Math.min(ab, ba);
        if (gap < bestGap) { best = t; bestGap = gap; }
    }
    return best;
}
