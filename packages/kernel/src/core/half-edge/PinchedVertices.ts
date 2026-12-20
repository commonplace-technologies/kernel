/**
 * Vertices where a mesh is pinched: fans of faces that meet at the point
 * only, with no edge between them (ADR-034 property 4, tag
 * `manifold-vertex-fan`; ADR-110 ruling 5).
 *
 * A Boolean of two cylinders, the smaller lying inside the larger and
 * touching its wall at one point (OpenCASCADE's `bopcut_simple` ZE7–ZF1),
 * has such a result: the cut is a solid whose tunnel touches its outer
 * wall at that point, and the reverse cut is two solids touching there.
 * Both are the right shape. The first is kept pinched; the second is kept
 * as two solids, the vertex split (`splitPinchBetweenShells`, ADR-034
 * property 4 as decided 2026-12-09). This reader finds them.
 *
 * A vertex is pinched when it has more outgoing half-edges than the fans
 * {@link collectVertexFans} gathers from `v.halfEdge`: that walk joins the
 * fans of a shared edge (ADR-110 D4) and leaves out a fan that meets the
 * others at the point only (ADR-109: one ring cycle per such fan).
 * O(H); never throws (a ring that does not close is not a pinch, and is
 * left to the validator to report).
 */

import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexFans } from './RadialRingCore';

/**
 * The pinched vertices of `mesh`, in mesh order.
 * @internal
 */
export function pinchedVertices(mesh: HalfEdgeMesh): Vertex[] {
    const outgoing = new Map<Vertex, number>();
    for (const h of mesh.halfEdges.values()) {
        const from = h.twin?.vertex;
        if (from) outgoing.set(from, (outgoing.get(from) ?? 0) + 1);
    }
    const bound = mesh.loopWalkBound();
    const out: Vertex[] = [];
    for (const v of mesh.vertices.values()) {
        const n = outgoing.get(v) ?? 0;
        if (n === 0) continue;
        let fanned = 0;
        try {
            for (const fan of collectVertexFans(v, bound, 'pinchedVertices')) fanned += fan.length;
        } catch {
            continue;
        }
        if (fanned < n) out.push(v);
    }
    return out;
}
