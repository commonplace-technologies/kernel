/**
 * Whether a corner fillet's tangent point lies within the vertex match
 * band of an edge that is neither leg and has no end there: a line from
 * the corner running along a leg within that band (fuzz hunt bucket
 * 3a1558905d, third cause: a loose line leaving a triangle's corner
 * 2.5e-5 rad off one side, out of the face's plane, 1e-5 from the side at
 * the tangent point). The arc drawn from that tangent point meets the edge
 * at once (ADR-108 K1 splits it there), a piece shorter than the band
 * whose end is off the leg; the arrangement fills the region between the
 * line and the first leg but not the sliver between the line and the
 * second, and the wing trim leaves the face's loop running through the
 * deleted wing. The same reading as a tangent point on a foreign vertex
 * (`FilletCorner.tangentOnForeignVertex`), for the edges.
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { halfEdgesNearBox } from './LocalReach';
import { distanceToEdgeCurve } from './SplitPiece';

/**
 * `true` when a point of `tangents` lies within `tol` of an edge other
 * than `legs` (either half) none of whose ends is within `tol` of it (an
 * end there is the vertex the fillet reuses or the foreign vertex
 * `tangentOnForeignVertex` reads).
 * @internal
 */
export function filletTangentNearEdge(
    mesh: HalfEdgeMesh, legs: readonly HalfEdge[], tangents: readonly Vector3[], tol: number,
): boolean {
    const own = new Set<HalfEdge>();
    for (const h of legs) { own.add(h); if (h.twin) own.add(h.twin); }
    return tangents.some((p) => {
        const pad = new Vector3(tol, tol, tol);
        const near = halfEdgesNearBox(mesh, p.clone().sub(pad), p.clone().add(pad)) ?? [...mesh.halfEdges.values()];
        return near.some((h) => {
            if (own.has(h) || !h.twin) return false;
            if (h.vertex.position.distanceTo(p) < tol || h.twin.vertex.position.distanceTo(p) < tol) return false;
            return distanceToEdgeCurve(mesh, h, p) < tol;
        });
    });
}
