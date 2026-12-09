/**
 * The commit imprint's nesting of a sheet of several faces inside a flat
 * face of its plane (the one-face case is `CommitImprint`'s `nestSheet`).
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { activeWeldTolerance } from './Cutter';
import { edgeStoresRadialRing } from './RadialRingCore';
import { flatFaceNormal } from './FaceRegion';
import { faceSize, loopPoints, outlineDistance } from './FaceOutlineMeasure';

/** Faces at most in a sheet {@link nestSheetGroup} nests (a hand-drawn sketch, not a mesh). */
const NEST_GROUP_MAX_FACES = 64;

/**
 * `nestSheet` (`CommitImprint`) for an open sheet of several faces: the faces joined to
 * `inner` across edges with a face on both sides, every one flat in
 * `outer`'s plane and wound with it, whose outline (the edges with nothing
 * on their other side) is one loop lying inside `outer`, clear of its
 * outline, with nothing of `outer`'s inside the sheet. The outline's free
 * halves, already threaded round the sheet, become `outer`'s hole. Returns
 * the sheet's faces, or `null` (the mesh as it was).
 *
 * @internal
 */
export function nestSheetGroup(
    mesh: HalfEdgeMesh, outer: Face, inner: Face, closed: (f: Face) => boolean,
    normalOf: (f: Face) => Vector3 | null = (f) => flatFaceNormal(mesh, f),
): Face[] | null {
    // (`inner` is the group's first member, refused below on the same tests.)
    if (!outer.outerLoop || !inner.outerLoop || closed(outer) || closed(inner) || inner.innerLoops.length > 0) return null;
    const n = normalOf(outer);
    if (!n) return null;
    const members: Face[] = [inner];
    const outline: HalfEdge[] = [];
    let shared = false;
    for (let i = 0; i < members.length; i++) {
        const f = members[i];
        if (closed(f) || f.innerLoops.length > 0 || members.length > NEST_GROUP_MAX_FACES) return null;
        const m = normalOf(f);
        if (!m || n.dot(m) <= 0) return null;
        for (const g of mesh.getFaceHalfEdges(f, 'outer')) {
            if (g.face !== f || !g.twin || edgeStoresRadialRing(g)) return null;
            const across = g.twin.face;
            if (across === null) { outline.push(g); continue; }
            if (across === outer) return null;
            shared = true;
            if (!members.includes(across)) members.push(across);
        }
    }
    // One face is `nestSheet`'s.
    if (!shared || outline.length === 0) return null;
    // The outline's free halves, threaded round the sheet: one loop.
    const start = outline[0].twin!;
    const cycle: HalfEdge[] = [];
    const onOutline = new Set(outline.map((g) => g.twin!));
    let h: HalfEdge | null = start;
    do {
        if (!h || !onOutline.has(h) || cycle.includes(h)) return null;
        cycle.push(h);
        h = h.next;
    } while (h !== start && cycle.length <= outline.length);
    if (h !== start || cycle.length !== outline.length) return null;
    const tol = activeWeldTolerance() * Math.max(1, faceSize(mesh, outer));
    const o0 = outer.outerLoop.vertex.position;
    const ring = cycle.map((x) => x.twin!).reverse();
    const pts = loopPoints(mesh, ring);
    if (pts.some((p) => Math.abs(p.clone().sub(o0).dot(n)) > tol)) return null;
    for (let i = 0; i < pts.length; i++) {
        const mid = pts[i].clone().lerp(pts[(i + 1) % pts.length], 0.5);
        for (const p of [pts[i], mid]) {
            if (outlineDistance(mesh, outer, p) <= tol || !mesh.pointInFaceTrimmed(p, outer, tol)) return null;
        }
    }
    for (const h0 of [outer.outerLoop, ...outer.innerLoops]) {
        const loop: HalfEdge[] = [];
        let x: HalfEdge | null = h0;
        do { loop.push(x!); x = x!.next; } while (x && x !== h0 && loop.length <= mesh.halfEdges.size);
        const ps = loopPoints(mesh, loop);
        if (members.some((f) => ps.some((p) => mesh.pointInFaceTrimmed(p, f, tol)))) return null;
    }
    mesh.punchHole(outer, start);
    return members;
}
