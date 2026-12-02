/**
 * ADR-109 phase 4, `ArrangementSync.reconcile` step 4b: the islands a
 * face's slits reached, rooted as holes once the slits are detached.
 */
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';

/**
 * Root each island the slits of `face`'s outer cycle reached as an inner
 * loop, once step 4b has detached the slits. Until then an island is a
 * `.next` cycle of the face in neither its outer loop nor its holes, and
 * the reads `rebuildFaceRegion` makes before it collects the loops again
 * see it as no hole of the face: a whole circle's sense, which a hole
 * fixes (`holeAnchoredSense`), fell to the centroid tie and walked the
 * hole forward (weekly tool soak run 3: a rectangle from a circle
 * on a face out to the face's edge). An island reached through a slit
 * from the cell's outer cycle lies outside the cell: a hole. The rebuild
 * re-collects the loops by winding all the same.
 * @internal
 */
export function rootIslandLoops(face: Face, candidates: Iterable<HalfEdge>, bound: number): void {
    const rooted = new Set<HalfEdge>();
    // The face's `.next` cycle through `start`; empty when it does not close on the face.
    const walk = (start: HalfEdge): HalfEdge[] => {
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        for (let k = 0; h && h.face === face && k <= bound; k++) {
            loop.push(h);
            h = h.next;
            if (h === start) return loop;
        }
        return [];
    };
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        if (!root) continue;
        rooted.add(root);
        for (const h of walk(root)) rooted.add(h);
    }
    for (const he of candidates) {
        for (const h of [he, he.twin]) {
            if (!h || h.face !== face || rooted.has(h)) continue;
            const loop = walk(h);
            if (loop.length === 0) continue;
            for (const x of loop) rooted.add(x);
            face.innerLoops.push(h);
        }
    }
}
