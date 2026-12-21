/**
 * A flat face of a BSP Boolean result whose outline touches itself: a
 * corner of the loop lies on another edge of the same loop, between that
 * edge's ends. The face is then two regions that meet at one point, written
 * as one loop that runs along the edge past the corner. Its moments (the
 * kernel's volume) read the loop as it is and are right, but no
 * triangulation of a loop that touches itself is: the soup the face is drawn
 * and measured with fills or drops a wedge beside the point (fuzz hunt
 * bucket d51db0e2ea, a 270-degree cylinder united with a circle loft whose
 * base touches the cylinder's axis edge: one wall facet of the faceted
 * result came out 0.35% off).
 *
 * Where it comes from: the two operands read the touch point a little apart
 * (1.4e-5 here, over the weld), so the BSP soup keeps a needle of no area
 * along the edge between the two readings, and the coplanar merge folds the
 * needle into the facet on either side of the point. The merge is right to
 * fold it; the point the needle held is then on the facet's own edge.
 *
 * What this pass does: the edge is split at the corner (the corner itself,
 * no new vertex), and the loop is cut there into its two regions, each a
 * face of its own on the same plane. The vertex ring at the corner then
 * goes once round, through both faces and the face across the split edge,
 * as at any other corner. It only cuts where both regions are outlines (wound
 * the face's way, with area), so a loop it cannot read as two regions is
 * left as it was.
 *
 * @see ./AssembleBrep.ts
 */
import { Vector3 } from '../math/linear';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { newEntityId } from '../half-edge/EntityId';
import { newFace } from '../half-edge/KernelJournal';
import { writeRingAroundFaces } from '../half-edge/VertexRing';
import { linkNext, retargetEnd, setHalfEdgeFace, setOuterLoop, setOutgoing } from '../half-edge/LinkSplice';
import { edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { invalidateFaceSimpleCache } from '../half-edge/MeshFaceSimple';

/** A loop's half-edges in order, or `null` when it does not close within `bound` steps. */
function loopOf(start: HalfEdge, bound: number): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    do {
        if (!h || out.length > bound) return null;
        out.push(h);
        h = h.next;
    } while (h !== start);
    return out;
}

/** Twice the vector area of the polygon through `points` (Newell's method). */
function vectorArea2(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return n;
}

/** Where `v` lies on the straight edge `e`: strictly between its ends and within `tol` of it. */
function strictlyOn(e: HalfEdge, v: Vertex, tol: number): boolean {
    const a = e.twin!.vertex.position, b = e.vertex.position, p = v.position;
    const ab = new Vector3().subVectors(b, a);
    const len2 = ab.lengthSq();
    if (!(len2 > 4 * tol * tol)) return false;
    const t = new Vector3().subVectors(p, a).dot(ab) / len2;
    const len = Math.sqrt(len2);
    if (t * len <= tol || (1 - t) * len <= tol) return false;
    const foot = a.clone().addScaledVector(ab, t);
    return foot.distanceTo(p) <= tol;
}

/** Re-enter `h` in the spatial index at its current ends. */
function reindexEdge(mesh: HalfEdgeMesh, h: HalfEdge): void {
    const start = h.twin!.vertex.position, end = h.vertex.position;
    mesh.spatialIndex.remove(h.id);
    mesh.spatialIndex.insert({ id: h.id, position: start, type: 'edge', start, end });
}

/**
 * Find one touch in `face` and cut it; the new face, or `null` when the
 * face's outline does not touch itself (or not in a way this reads).
 */
function splitOneTouch(mesh: HalfEdgeMesh, face: Face, tol: number): Face | null {
    if (face.surface.kind !== 'planar' || face.innerLoops.length > 0 || !face.outerLoop) return null;
    const loop = loopOf(face.outerLoop, mesh.loopWalkBound());
    if (!loop || loop.length < 4) return null;
    if (loop.some((h) => h.curve.type !== 'line' || !h.twin)) return null;
    const normal = vectorArea2(loop.map((h) => h.vertex.position));
    const area2 = normal.length();
    if (!(area2 > 0)) return null;
    normal.divideScalar(area2);
    const seen = new Set<Vertex>();
    for (const h of loop) {
        if (seen.has(h.vertex)) return null; // already through a vertex twice: rule 32's to read
        seen.add(h.vertex);
    }
    for (let i = 0; i < loop.length; i++) {
        const hIn = loop[i];
        const v = hIn.vertex;
        for (let j = 0; j < loop.length; j++) {
            const e = loop[j];
            if (e === hIn || e === loop[(i + 1) % loop.length]) continue;
            if (!strictlyOn(e, v, tol)) continue;
            const t = e.twin!;
            const across = t.face;
            if (!across || across === face || edgeStoresRadialRing(e) || t.curve.type !== 'line') continue;
            const acrossLoop = loopOf(t, mesh.loopWalkBound());
            if (!acrossLoop || acrossLoop.some((x) => x.vertex === v)) continue;
            // The two regions `loop` makes once cut at `v`, by their
            // corners: `v`, then round from `hOut` to `e`'s start; and
            // `b` (the end of `e`), then round to `v` again.
            const k = j;
            const first: Vector3[] = [v.position];
            for (let s = (i + 1) % loop.length; s !== k; s = (s + 1) % loop.length) first.push(loop[s].vertex.position);
            const second: Vector3[] = [e.vertex.position];
            for (let s = (k + 1) % loop.length; s !== (i + 1) % loop.length; s = (s + 1) % loop.length) second.push(loop[s].vertex.position);
            const floor = area2 * RESOLUTION_REL;
            if (first.length < 3 || second.length < 3) continue;
            if (!(vectorArea2(first).dot(normal) > floor) || !(vectorArea2(second).dot(normal) > floor)) continue;
            return cut(mesh, face, e, hIn, v);
        }
    }
    return null;
}

/** Split `e` (a → b) at `v` and cut `face`'s loop there into two faces. */
function cut(mesh: HalfEdgeMesh, face: Face, e: HalfEdge, hIn: HalfEdge, v: Vertex): Face {
    const t = e.twin!;
    const b = e.vertex;
    const hOut = hIn.next!, eNext = e.next!;
    // Found by walking: a merged loop's `.prev` is not kept up to date.
    let tPrev = t;
    while (tPrev.next !== t) tPrev = tPrev.next!;
    // The new edge v → b (and b → v), on the two faces `e` was between.
    const { h1: vb, h2: bv } = mesh.createHalfEdgePair(v, b, e.curve);
    if (e.isSoft) { vb.isSoft = true; bv.isSoft = true; }
    if (e.lineage) vb.lineage = e.lineage;
    if (t.lineage) bv.lineage = t.lineage;
    // `e` now ends at `v`; `t` now starts there, after `b → v`.
    retargetEnd(e, v);
    if (b.halfEdge === t) setOutgoing(b, bv);
    linkNext(tPrev, bv);
    linkNext(bv, t);
    setHalfEdgeFace([bv], t.face);
    // Cut the loop at `v`: e → hOut … and v → b → … → hIn.
    linkNext(e, hOut);
    linkNext(hIn, vb);
    linkNext(vb, eNext);
    reindexEdge(mesh, e);
    reindexEdge(mesh, t);
    const part = newFace({
        id: newEntityId(),
        outerLoop: vb,
        innerLoops: [],
        surface: { ...face.surface },
        ...(face.tags ? { tags: face.tags } : {}),
        ...(face.hidden ? { hidden: true as const } : {}),
    });
    const partLoop: HalfEdge[] = [];
    for (let h: HalfEdge = vb; ; h = h.next!) {
        partLoop.push(h);
        if (h.next === vb) break;
    }
    setHalfEdgeFace(partLoop, part);
    setOuterLoop(face, e);
    mesh.faces.set(part.id, part);
    writeRingAroundFaces([face, part, t.face], mesh.loopWalkBound());
    invalidateFaceSimpleCache(mesh, face);
    invalidateFaceSimpleCache(mesh, part);
    mesh.reindexFace(face);
    mesh.reindexFace(part);
    return part;
}

/**
 * Cut every flat face of `mesh` whose outline touches itself (a corner on
 * another of its edges, within `tol`) into the regions either side of the
 * touch. `lineage`, when given, is the result face → source ids map the
 * assembly keeps: each new face takes the ids of the face it was cut from.
 * Returns how many cuts were made.
 * @internal
 */
export function splitTouchingLoops(mesh: HalfEdgeMesh, tol: number, lineage?: Map<string, Set<number>>): number {
    let cuts = 0;
    const queue = [...mesh.faces.values()];
    while (queue.length > 0) {
        const face = queue.pop()!;
        const part = splitOneTouch(mesh, face, tol);
        if (!part) continue;
        cuts++;
        const ids = lineage?.get(face.id);
        if (ids) lineage!.set(part.id, new Set(ids));
        queue.push(face, part);
    }
    return cuts;
}
