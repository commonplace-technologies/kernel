/**
 * A corner another sheet only touches.
 *
 * A line drawn on a face can divide it at a point where the corner of
 * another sheet lies on the face: the line's ends are joined to that
 * corner, so the sheet sits in the ring there with the line. While the line
 * is loose nothing runs between the two. Once the line bounds a part of the
 * face on each side, the face's loop arrives along one edge and leaves along
 * another, and the sheet can stand between them in the ring. No ring order
 * then threads the face and the sheet both: the loop would run round the
 * sheet. The sheet only touches the face at that point, and a point touch is
 * kept as two points, never shared (ADR-034 property 5).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { halfEdgesOfEdge } from './RadialRingCore';
import { retargetEnd, setOutgoing } from './LinkSplice';
import { collectVertexRing, isDetachedWire, threadVertexFromRing, writeFanOrder } from './VertexRing';

/**
 * Write the threading through `v` from the ring `from` is on, after giving a
 * vertex of its own to each sheet that stands between two edges of a loop of
 * `face` there. A sheet that shares an edge or a face with what stays keeps
 * its place. The ring's half-edges as they were are returned.
 * @internal
 */
export function threadCornerOfFace(mesh: HalfEdgeMesh, v: Vertex, face: Face, bound: number, from: HalfEdge): HalfEdge[] {
    const site = 'threadCornerOfFace';
    const whole = collectVertexRing(v, bound, site, from);
    let ring = whole;
    for (const into of whole) {
        if (into.twin!.face !== face || !ring.includes(into)) continue;
        const between = standingBetween(ring, into, face);
        if (between.length === 0) continue;
        const parted = new Set(between);
        if (between.some((x) => halfEdgesOfEdge(x).some((y) => !parted.has(y.twin!.vertex === v ? y : y.twin!)))) continue;
        ring = ring.filter((x) => !parted.has(x));
        const w = mesh.addVertex(v.position);
        if (v.tol !== undefined) w.tol = v.tol;
        for (const x of between) retargetEnd(x.twin!, w);
        writeRing(between);
        writeRing(ring);
        setOutgoing(w, between[0]);
        if (v.halfEdge && parted.has(v.halfEdge)) setOutgoing(v, ring[0]);
    }
    threadVertexFromRing(v, bound, site, ring.includes(from) ? from : ring[0]);
    return whole;
}

/**
 * The half-edges of `ring` from the first to the last with a face beside
 * them, between `into` (the loop of `face` arrives along it) and the edge
 * the loop leaves along. Empty when there are none, or when a face passes
 * from one of them to the rest of the ring.
 */
function standingBetween(ring: readonly HalfEdge[], into: HalfEdge, face: Face): HalfEdge[] {
    const at = ring.indexOf(into);
    const between: HalfEdge[] = [];
    for (let k = 1; k < ring.length; k++) {
        const x = ring[(at + k) % ring.length];
        if (x.face === face) break;
        between.push(x);
    }
    while (between.length > 0 && isDetachedWire(between[0])) between.shift();
    while (between.length > 0 && isDetachedWire(between[between.length - 1])) between.pop();
    const edges = between.filter((x) => !isDetachedWire(x));
    const closed = edges.every((x, i) => x.twin!.face === edges[(i + 1) % edges.length].face);
    return closed ? between : [];
}

/** Write `ring` (outgoing half-edges in ring order) as one ring cycle, and the threading from it. */
function writeRing(ring: readonly HalfEdge[]): void {
    writeFanOrder(ring.slice().reverse(), new Set(ring.filter(isDetachedWire)));
}
