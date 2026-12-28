/**
 * Bring the wires of a loop about to close together in the vertex rings.
 *
 * Face detection closes a loop along the stored ring: at each of its
 * vertices the loop's two wires must follow one another there. Detached
 * wires in one face's corner, or in the gaps of an open fan, bound nothing
 * against each other, so their order says nothing about the model; the
 * vertex sorts order them by projected angle. A third wire in the same gap, drawn there earlier, can
 * stand between the loop's two and keep it open.
 */
import type { HalfEdge } from './HalfEdgeMesh';
import { isDetachedWire, ringPredecessor, spliceRings } from './VertexRing';

/** The next threaded member of the ring after `h` (`h` itself when it is the only one), or `null` when all are detached. */
function nextThreaded(h: HalfEdge): HalfEdge | null {
    let r = h.rotationNext;
    while (r && r !== h && isDetachedWire(r)) r = r.rotationNext;
    return r && !isDetachedWire(r) ? r : null;
}

/**
 * How to make `second` follow `first` in their ring by moving one detached
 * wire: `undefined` when it follows already, `null` when it cannot. The
 * wire stays in the face's corner it is in; one in a gap of the fan may go
 * to another gap, since both open on the same space.
 */
function followMove(first: HalfEdge, second: HalfEdge, bound: number): (() => void) | undefined | null {
    if (first.rotationNext === second) return undefined;
    const mover = isDetachedWire(second) ? second : isDetachedWire(first) ? first : null;
    if (!mover) return null;
    const from = nextThreaded(mover);
    const to = mover === second ? nextThreaded(first) : isDetachedWire(second) ? nextThreaded(second) : second;
    const inGap = (next: HalfEdge | null): boolean => next === null || next.face === null;
    if (from !== to && !(inGap(from) && inGap(to))) return null;
    return () => {
        spliceRings(ringPredecessor(mover, bound)!, mover); // out of the ring
        spliceRings(mover === second ? first : ringPredecessor(second, bound)!, mover);
    };
}

/**
 * Where `edge` runs from one post's foot to the other's, put each post
 * next to it in the ring at that foot, on one side of the edge, so that
 * the loop `edge`, post, copy, post closes when the copy is drawn. Only
 * detached wires move, and none into or out of a face's corner: no face's
 * loop changes. Nothing moves when the three stand together already, or
 * when a face keeps them apart at either foot. `atStart` and `atEnd` are the
 * posts' half-edges leaving `edge`'s start and end; `bound` is the mesh's
 * `loopWalkBound()`. O(degree).
 * @internal
 */
export function bringPostsTogether(edge: HalfEdge, atStart: HalfEdge, atEnd: HalfEdge, bound: number): void {
    const back = edge.twin!;
    const sides = [
        [followMove(back, atEnd, bound), followMove(atStart, edge, bound)],
        [followMove(edge, atStart, bound), followMove(atEnd, back, bound)],
    ].filter((side) => side.every((move) => move !== null));
    const moves = sides.map((side) => side.filter((move) => !!move)).sort((s, t) => s.length - t.length)[0];
    for (const move of moves ?? []) move!();
}
