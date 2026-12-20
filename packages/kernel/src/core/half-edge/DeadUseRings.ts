/**
 * Taking deleted uses out of the radial rings they sat in (ADR-110).
 * @internal
 */
import type { HalfEdge } from './HalfEdgeMesh';
import { requireRadialEdgeOps } from './RadialRingCore';

/**
 * Before the half-edges in `dead` are deleted: a dead half that is one
 * use of an edge with others (a plane face's side of an edge a face off
 * the plane also uses) leaves the edge's radial ring, and the uses left
 * are linked again (one left stores none). Left in the ring, the next
 * read of the edge's halves (`halfEdgesOfEdge`) returns the deleted
 * pair. A ring that does not close within `bound` is left for the
 * validator to report.
 * @internal
 */
export function unlinkDeadUses(dead: ReadonlySet<HalfEdge>, bound: number, where: string): void {
    const done = new Set<HalfEdge>();
    for (const h of dead) {
        if (!h.radialNext || done.has(h)) continue;
        const ring: HalfEdge[] = [];
        let m: HalfEdge | null = h;
        let k = 0;
        do {
            ring.push(m);
            done.add(m);
            m = m.radialNext;
        } while (m && m !== h && ++k <= bound);
        if (m !== h) continue;
        const uses = ring.filter((x) => !dead.has(x) && x.face);
        const free = ring.flatMap((x) => (x.twin ? [x, x.twin] : [x])).filter((x) => !dead.has(x) && !uses.includes(x));
        requireRadialEdgeOps(where).linkRing(uses, free);
    }
}
