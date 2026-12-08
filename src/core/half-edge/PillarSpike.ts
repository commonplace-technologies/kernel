/**
 * A flat face's outline folded back on itself along a pillar, after a
 * curved wall is offset (`TrimmedRailOffset.ts`), straightened out.
 *
 * Offsetting a curved wall lifts each corner its wall edge meets onto a
 * pillar: a straight edge from the old corner to the moved one, threaded
 * into the flat face that slides with the wall. When the edge that face
 * runs on to from the old corner lies on the pillar's own line, back the
 * way the pillar came (a revolve's cap divided at a seam, the seam lying
 * in the plane of the wall at the end of the pushed piece), the outline
 * runs out along the pillar and back over it: a spike of no area. The
 * face's area and moments come out right (the spike's out and back
 * cancel), but the outline is not a simple polygon, and a triangulation
 * of it fills the spike with triangles that are not on the face, so the
 * surface the face renders and exports encloses more than the solid does.
 *
 * The fix is topological: of the two edges, the shorter lies on the
 * longer. The longer is cut back to the shorter's far end (that corner
 * already exists), and the shorter moves into the face across the longer,
 * where its line now runs. The outline loses its spike, the face across
 * gains the corner, and no vertex or edge is added or removed.
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { writeRingFromThreading } from './VertexRing';
import { linkNext, rerootLoops, retargetEnd, setHalfEdgeFace, setOutgoing, threadBetween } from './LinkSplice';

/**
 * Straighten every spike a pillar half-edge in `pillars` makes with the
 * edge before or after it in its face (see the module docstring).
 * `tol` is the distance under which a corner lies on an edge's line.
 * Returns how many spikes were straightened.
 * @internal
 */
export function straightenPillarSpikes(mesh: HalfEdgeMesh, pillars: Iterable<HalfEdge>, tol: number): number {
    let fixed = 0;
    for (const p of pillars) {
        if (!p.face || !p.twin) continue;
        if (p.prev && straightenSpike(mesh, p.prev, p, tol)) fixed++;
        else if (p.next && straightenSpike(mesh, p, p.next, tol)) fixed++;
    }
    return fixed;
}

/**
 * `a` then `b` in one face's loop, both straight, `b` running back along
 * `a`: cut the longer back to the shorter's far end and move the shorter
 * into the face across the longer. `false` (nothing changed) when they do
 * not fold back, or when the move would not leave two simple loops.
 */
function straightenSpike(mesh: HalfEdgeMesh, a: HalfEdge, b: HalfEdge, tol: number): boolean {
    const face = a.face;
    if (!face || b.face !== face || a.next !== b || !a.twin || !b.twin) return false;
    if (a.curve.type !== 'line' || b.curve.type !== 'line') return false;
    const o = a.twin.vertex, y = a.vertex, t = b.vertex;
    if (o === t) return false; // the same edge out and back: not this shape
    const la = o.position.distanceTo(y.position), lb = y.position.distanceTo(t.position);
    if (Math.abs(la - lb) <= tol) return false;
    const aShorter = la < lb;
    const short = aShorter ? a : b, long = aShorter ? b : a;
    const far = aShorter ? o : t; // the shorter's end away from the fold
    // `far` must lie on the longer edge, strictly inside it.
    const s = long.twin!.vertex.position, e = long.vertex.position;
    const dir = e.clone().sub(s);
    const len2 = dir.lengthSq();
    if (len2 === 0) return false;
    const u = far.position.clone().sub(s).dot(dir) / len2;
    if (!(u > 0 && u < 1)) return false;
    if (s.clone().addScaledVector(dir, u).distanceTo(far.position) > tol) return false;
    const across = long.twin!.face;
    // The shorter moves next to the longer's twin: that face must be
    // another face, not already bounded by the shorter's twin.
    if (!across || across === face || short.twin!.face === across) return false;
    // At least a triangle must remain.
    let n = 0;
    for (let h: HalfEdge | null = face.outerLoop; h; h = h.next) {
        if (++n > mesh.loopWalkBound()) return false;
        if (h.next === face.outerLoop) break;
    }
    if (n - 1 < 3) return false;

    const L = long.twin!;
    const touched: HalfEdge[] = [short, long, L];
    if (aShorter) {
        // a = o→y (short), b = y→t (long), far = o. `b` becomes o→t;
        // `a` moves into `across` after L (now t→o), before L's old next.
        const before = a.prev!, after = L.next!;
        retargetEnd(L, o);
        linkNext(before, b);
        threadBetween(a, L, after);
        touched.push(before, after);
    } else {
        // a = o→y (long), b = y→t (short), far = t. `a` becomes o→t;
        // `b` moves into `across` before L (now t→o), after L's old prev.
        const after = b.next!, before = L.prev!;
        retargetEnd(a, t);
        linkNext(a, after);
        threadBetween(b, before, L);
        touched.push(before, after);
    }
    setHalfEdgeFace([short], across);
    rerootLoops(face, new Set([short]), long);
    // `y` no longer starts the longer edge on this side.
    if (y.halfEdge === (aShorter ? b : L)) setOutgoing(y, aShorter ? a.twin : b);
    writeRingFromThreading(touched);
    for (const x of [long, L]) {
        const start = x.twin!.vertex.position, end = x.vertex.position;
        mesh.spatialIndex.update({ id: x.id, position: start, type: 'edge', start, end });
    }
    return true;
}
