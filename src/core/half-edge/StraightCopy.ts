/**
 * The imprint's check for a stretch already drawn (Imprint.ts, step 2 of
 * `applyPlan`).
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';

/**
 * Whether a straight edge already runs from `a` or `b` to the other's
 * place (within `tol`): the stretch `a b` drawn again. A sheet meeting
 * a face at a corner and crossing it there is cut first, along the same
 * line, as a wire from that corner; splitting the face along a second
 * edge from the corner, coincident with the wire, leaves the vertex sort
 * a tie, and both faces' loops wound through each other. A ring that
 * does not close answers `false`.
 * @internal
 */
export function straightCopyAt(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, tol: number): boolean {
    for (const [from, to] of [[a, b], [b, a]] as const) {
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(from, mesh.loopWalkBound(), 'imprint/straightCopyAt');
        } catch {
            return false;
        }
        if (ring.some((h) => h.curve.type === 'line' && h.vertex.position.distanceTo(to.position) <= tol)) return true;
    }
    return false;
}
