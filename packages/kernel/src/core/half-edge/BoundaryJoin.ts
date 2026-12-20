/**
 * Joining a face's outside (null-face) boundary halves at one of its
 * corners when the face is lifted off that corner (`extrudeFace` step 4).
 * @module
 */
import type { HalfEdge } from './HalfEdgeMesh';
import { closeChain, linkNext } from './LinkSplice';

/**
 * Thread `incoming` (a boundary half arriving at a corner) straight to
 * `outgoing` (the boundary half leaving it). Where the outside loop ran
 * between them around another face that touches the corner at a point (a
 * circle drawn tangent to a rectangle's side, then the rectangle
 * revolved), that excursion is closed on itself at the corner, so the
 * other face keeps an outside loop and a ring of its own there: stitching `incoming` to
 * `outgoing` alone left the excursion's last half threaded into the
 * lifted face's loop, and the vertex ring read off the threading broke
 * (fuzz hunt bucket 9b341efffb).
 * @internal
 */
export function joinBoundaryAt(incoming: HalfEdge, outgoing: HalfEdge, bound: number): void {
    const first = incoming.next;
    if (first && first !== outgoing && first.twin?.vertex === incoming.vertex) {
        let last: HalfEdge | null = null;
        let h: HalfEdge | null = first;
        for (let k = 0; h && k <= bound; k++) {
            if (h.next === outgoing) { last = h; break; }
            h = h.next;
        }
        // Closed at the corner: it ends arriving where it started.
        if (last && last.vertex === incoming.vertex) {
            // The other face's fan is now a cycle of its own at the
            // corner (two fans meeting at a point): its ring entry follows.
            closeChain(last, first);
        }
    }
    linkNext(incoming, outgoing);
}
