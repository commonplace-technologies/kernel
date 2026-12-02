/**
 * The far end of a line two sheets share (`SharedLines.ts`): a vertex of
 * the other sheet's outline, where the wire's own sheet has no edge.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire } from './VertexRing';

/** Each face across an edge of `face`'s loops. */
function neighbours(face: Face, bound: number): Face[] {
    const out: Face[] = [];
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let k = 0; h && k < bound; k++) {
            const g = h.twin?.face;
            if (g) out.push(g);
            h = h.next;
            if (h === root) break;
        }
    }
    return out;
}

/** Is any of `targets` reached from `face` across edges (one sheet)? */
function reaches(mesh: HalfEdgeMesh, face: Face, targets: ReadonlySet<Face>): boolean {
    const bound = mesh.loopWalkBound();
    const seen = new Set<Face>([face]);
    const queue = [face];
    while (queue.length > 0) {
        const f = queue.pop()!;
        if (targets.has(f)) return true;
        for (const g of neighbours(f, bound)) {
            if (!seen.has(g)) {
                seen.add(g);
                queue.push(g);
            }
        }
    }
    return false;
}

/**
 * The detached wire `w` leaves, at its origin, a vertex `face` has no edge
 * at, whose edges `threaded` are: is that vertex on another sheet's
 * outline, with `w` leaving `face`'s loop at its other end, and lying in
 * `face` and in a face of that sheet here (`inPlane`)? Then `w` lies in
 * `face` as at a tip.
 * @internal
 */
export function wireEndsOnOtherSheet(
    mesh: HalfEdgeMesh,
    w: HalfEdge,
    face: Face,
    threaded: readonly HalfEdge[],
    inPlane: (f: Face) => boolean,
): boolean {
    const there = collectVertexRing(w.vertex, mesh.loopWalkBound(), 'wireInFaceAt');
    if (!there.some((e) => !isDetachedWire(e) && (e.face === face || e.twin?.face === face))) return false;
    const here = new Set<Face>();
    for (const e of threaded) {
        if (e.face) here.add(e.face);
        if (e.twin?.face) here.add(e.twin.face);
    }
    return inPlane(face) && [...here].some(inPlane) && !reaches(mesh, face, here);
}
