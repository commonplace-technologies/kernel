/**
 * A face loop the imprint left running out along one edge and straight
 * back along another that lies on it within the band: a spike of no
 * width. A cut's curve that runs beside an edge of the face for a
 * stretch, inside the band, before it leaves (a box's side plane through
 * the circle a torus rests on, tangent to it at the box's corner: the
 * section hugs the circle for 3.4e-3 at 2.8e-6 off it; fuzz hunt
 * ed0be730ed) is cut in along that stretch beside the edge. The other
 * operand holds one edge there, so one of the two found no partner
 * (`imprint:unpartnered`).
 *
 * The two edges are one: the faces on their far sides take each other as
 * neighbors across one edge, on the curve of the one that is not a
 * charted section (the edge the face had), and the spike leaves the loop.
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { edgeHolds, tubeOf } from './ImprintTubes';
import { linkNext, linkTwins, rerootLoops, retargetEnd, setOutgoing } from './LinkSplice';
import { edgeStoresRadialRing } from './RadialRingCore';
import { collectVertexRing, writeRingFromThreading } from './VertexRing';
import { vertexTolerance } from './TouchBand';
import { setVertexTolerance } from './ToleranceOps';

/** Samples of each edge read against the other. */
const SPIKE_SAMPLES = 7;
/** Curves solved on two surfaces: the other edge's curve is kept over one of these. */
const CHARTED: ReadonlySet<string> = new Set(['patch-intersection', 'surface-intersection']);

/**
 * Zip every spike of no width in `mesh`'s face loops (the module doc).
 * Declines a spike whose two far sides are one face or the spike's own
 * face, an edge with other uses, or a face left with fewer than three
 * edges. Returns how many were zipped.
 * @internal
 */
export function zipLoopSpikes(mesh: HalfEdgeMesh, tol: number): number {
    let zipped = 0;
    for (const face of [...mesh.faces.values()]) {
        for (let again = true; again && mesh.faces.get(face.id) === face;) {
            again = false;
            const loop = mesh.getFaceHalfEdges(face, 'all');
            for (const p of loop) {
                const q = p.next;
                if (q && isSpike(mesh, face, p, q, tol) && mesh.getFaceHalfEdges(face, 'outer').length >= 5) {
                    zip(mesh, face, p, q, tol);
                    zipped++;
                    again = true;
                    break;
                }
            }
        }
    }
    return zipped;
}

/**
 * Zip `p` then `q` in `face`'s loop when they are a spike of no width
 * ({@link zipLoopSpikes}'s test, for one pair). Returns whether it did.
 * @internal
 */
export function zipSpike(mesh: HalfEdgeMesh, face: Face, p: HalfEdge, q: HalfEdge, tol: number): boolean {
    if (p.next !== q || !isSpike(mesh, face, p, q, tol) || mesh.getFaceHalfEdges(face, 'outer').length < 5) return false;
    zip(mesh, face, p, q, tol);
    return true;
}

/** `p` then `q` in `face`'s loop go out and back along one stretch, and may be zipped. */
function isSpike(mesh: HalfEdgeMesh, face: Face, p: HalfEdge, q: HalfEdge, tol: number): boolean {
    const pt = p.twin, qt = q.twin;
    if (q === p || q.face !== face || !pt || !qt) return false;
    if (q.vertex !== pt.vertex && !baseToJoin(mesh, p, q, tol)) return false;
    if (!pt.face || !qt.face || pt.face === face || qt.face === face || pt.face === qt.face) return false;
    if (edgeStoresRadialRing(p) || edgeStoresRadialRing(q)) return false;
    const band = tol + Math.max(tubeOf(p), tubeOf(q));
    return sampleHalfEdgeUniform(p, SPIKE_SAMPLES, mesh).slice(1, -1).every((x) => edgeHolds(mesh, q, x, band))
        && sampleHalfEdgeUniform(q, SPIKE_SAMPLES, mesh).slice(1, -1).every((x) => edgeHolds(mesh, p, x, band));
}

/**
 * Where the spike's two edges leave its base at two vertices (each cut
 * split there on its own, a band apart): the one to fold into the other,
 * a vertex only the spike's edge and the loop's edge beside it meet (a
 * split of one edge), the end of the kept curve's edge kept where either
 * may go. `null` when neither may, or they are not within the band.
 */
function baseToJoin(mesh: HalfEdgeMesh, p: HalfEdge, q: HalfEdge, tol: number): { drop: Vertex; keep: Vertex } | null {
    const v1 = p.twin!.vertex, v2 = q.vertex;
    if (v1.position.distanceTo(v2.position) > tol + Math.max(tubeOf(p), tubeOf(q), vertexTolerance(v1), vertexTolerance(v2))) return null;
    const bound = mesh.halfEdges.size + 1;
    const two = (v: Vertex, a: HalfEdge, b: HalfEdge | null | undefined) => {
        const ring = collectVertexRing(v, bound, 'ImprintSpikes');
        return !!b && ring.length === 2 && ring.includes(a) && ring.includes(b);
    };
    const dropV1 = two(v1, p, mesh.getFaceHalfEdges(p.face!, 'all').find((h) => h.next === p)?.twin), dropV2 = two(v2, q.twin!, q.next);
    if (dropV1 && (keepsQ(p, q) || !dropV2)) return { drop: v1, keep: v2 };
    return dropV2 ? { drop: v2, keep: v1 } : null;
}

/** The spike's edge whose curve the zipped edge keeps is `q`'s: the one that is not a charted section. */
const keepsQ = (p: HalfEdge, q: HalfEdge): boolean => CHARTED.has(p.curve.type) || !CHARTED.has(q.curve.type);

/** Take `p` and `q` (in `face`, `p` into the spike's tip, `q` back) out; their twins become one edge. */
function zip(mesh: HalfEdgeMesh, face: Face, p: HalfEdge, q: HalfEdge, tol: number): void {
    const pt = p.twin!, qt = q.twin!;
    const base = q.vertex === pt.vertex ? null : baseToJoin(mesh, p, q, tol);
    const pre = mesh.getFaceHalfEdges(face, 'all').find((h) => h.next === p)!;
    const post = q.next!;
    // An open base: the vertex only its split edge meets goes, its edges ending at the other.
    if (base) {
        for (const h of mesh.halfEdges.values()) if (h.vertex === base.drop) retargetEnd(h, base.keep);
        mesh.spatialIndex.remove(base.drop.id);
        mesh.vertices.delete(base.drop.id);
        if (base.keep.halfEdge === p || base.keep.halfEdge === null) setOutgoing(base.keep, post);
    }
    linkNext(pre, post);
    rerootLoops(face, new Set([p, q]), post);
    // `pt` runs as `q` does, `qt` as `p`: each takes the kept edge's curve in its own direction.
    const [from, to] = keepsQ(p, q) ? [q, pt] : [p, qt];
    to.curve = from.curve;
    to.curveForward = from.curveForward;
    for (const h of [pt, qt]) h.paramTrim = undefined;
    const edgeTol = Math.max(p.tol ?? 0, q.tol ?? 0);
    for (const h of [pt, qt]) h.tol = edgeTol > 0 ? edgeTol : undefined;
    linkTwins(pt, qt);
    // The tip is `p`'s end, left with `pt` leaving it; the base, `pt`'s end, with `post`.
    if (p.vertex.halfEdge === q) setOutgoing(p.vertex, pt);
    if (pt.vertex.halfEdge === p) setOutgoing(pt.vertex, post);
    for (const x of [p, q]) {
        mesh.spatialIndex.remove(x.id);
        mesh.halfEdges.delete(x.id);
    }
    writeRingFromThreading([pre, pt, post]);
    for (const f of [face, pt.face, qt.face]) {
        if (!f) continue;
        f.isSimpleCache = null;
        mesh.reindexFace(f);
    }
    mesh.reindexEdgePair(pt);
    // Zipped at no distance, or within its edge's tolerance, the corner stores none of its own.
    if (base) setVertexTolerance(base.keep, Math.max(base.keep.tol ?? 0, base.drop.tol ?? 0, base.keep.position.distanceTo(base.drop.position)));
}
