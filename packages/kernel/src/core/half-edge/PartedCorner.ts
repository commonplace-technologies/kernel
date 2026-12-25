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
 * its place. The ring's half-edges as they were are returned, and `rejoin`,
 * which puts them back on `v` in that order.
 * @internal
 */
export function threadCornerOfFace(
    mesh: HalfEdgeMesh, v: Vertex, face: Face, bound: number, from: HalfEdge,
): { ring: HalfEdge[]; rejoin: () => void } {
    const site = 'threadCornerOfFace';
    const whole = collectVertexRing(v, bound, site, from);
    const was = v.halfEdge;
    const corners: Vertex[] = [];
    let ring = whole;
    for (const sheet of touchingSheets(whole, face)) {
        if (!sheet.some((x) => standsBetween(ring, x, face))) continue;
        const parted = new Set(sheet);
        if (sheet.some((x) => halfEdgesOfEdge(x).some((y) => !parted.has(y.twin!.vertex === v ? y : y.twin!)))) continue;
        ring = ring.filter((x) => !parted.has(x));
        // Another opening of the corner takes the sheet, if there is one: not
        // one inside the face's own sector (between other sheets standing
        // there), where the sheet would stand between its edges again.
        const gap = ring.findIndex((x, i) => !isDetachedWire(x) && x.twin!.face === null && !faceSectorAfter(ring, i, face));
        if (gap >= 0) {
            ring.splice(gap + 1, 0, ...sheet);
            writeRing(ring);
            continue;
        }
        const w = mesh.addVertex(v.position);
        corners.push(w);
        if (v.tol !== undefined) w.tol = v.tol;
        for (const x of sheet) retargetEnd(x.twin!, w);
        writeRing(sheet);
        writeRing(ring);
        setOutgoing(w, sheet[0]);
        if (v.halfEdge && parted.has(v.halfEdge)) setOutgoing(v, ring[0]);
    }
    threadVertexFromRing(v, bound, site, ring.includes(from) ? from : ring[0]);
    const rejoin = (): void => {
        if (ring === whole) {
            threadVertexFromRing(v, bound, site, from);
            return;
        }
        for (const x of whole) retargetEnd(x.twin!, v);
        writeRing(whole);
        setOutgoing(v, was);
        for (const w of corners) {
            setOutgoing(w, null);
            mesh.spatialIndex.remove(w.id);
            mesh.vertices.delete(w.id);
        }
    };
    return { ring: whole, rejoin };
}

/**
 * The edges of `ring` with a face beside them, grouped by the faces that
 * pass from one to the next at the vertex, without the group `face` is in.
 * Each group is in ring order. The sheets can cross at the vertex, so the
 * edges of one need not be neighbors in the ring.
 */
function touchingSheets(ring: readonly HalfEdge[], face: Face): HalfEdge[][] {
    const edges = ring.filter((x) => !isDetachedWire(x));
    const group = new Map<HalfEdge, number>(edges.map((x, i) => [x, x.face === face || x.twin!.face === face ? -1 : i]));
    for (const x of edges) {
        // (`face`'s own loop is not threaded here yet.)
        const next = x.twin!.face && x.twin!.face !== face ? x.twin!.next : null;
        const a = group.get(x)!, b = next ? group.get(next) : undefined;
        if (b === undefined || a === b) continue;
        const to = Math.min(a, b), was = Math.max(a, b);
        for (const [y, g] of group) if (g === was) group.set(y, to);
    }
    const out = new Map<number, HalfEdge[]>();
    for (const [x, g] of group) if (g >= 0) out.set(g, [...(out.get(g) ?? []), x]);
    return [...out.values()];
}

/** Whether the sector after `ring[i]` is `face`'s: a loop of it arrives at `ring[i]` or the last of its edges before, and has not left again. */
function faceSectorAfter(ring: readonly HalfEdge[], i: number, face: Face): boolean {
    for (let k = 0; k < ring.length; k++) {
        const y = ring[(i - k + ring.length) % ring.length];
        if (y.twin!.face === face) return true;
        if (y.face === face) return false;
    }
    return false;
}

/** Whether a loop of `face` arrives, at the last of its edges before `x` in `ring`, and has not left again. */
function standsBetween(ring: readonly HalfEdge[], x: HalfEdge, face: Face): boolean {
    const at = ring.indexOf(x);
    for (let k = 1; k < ring.length; k++) {
        const y = ring[(at - k + ring.length) % ring.length];
        if (y.twin!.face === face) return true;
        if (y.face === face) return false;
    }
    return false;
}

/** Write `ring` (outgoing half-edges in ring order) as one ring cycle, and the threading from it. */
function writeRing(ring: readonly HalfEdge[]): void {
    writeFanOrder(ring.slice().reverse(), new Set(ring.filter(isDetachedWire)));
}
