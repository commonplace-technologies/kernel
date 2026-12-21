/**
 * A Revolve profile that shares edges with other faces of its sheet: a
 * rectangle drawn on the ground and divided by a line, one piece turned
 * about an edge.
 *
 * The profile is revolved as if it stood alone, and the pieces of the
 * sheet beside it stay joined to the solid along the edges they shared
 * with it, as a push of one face of a divided sheet keeps its neighbors
 * joined. Three steps:
 *
 * 1. {@link detachSharedProfile} gives the profile edges and corners of
 *    its own (nothing moves); each neighbor keeps its half of a shared
 *    edge as an open boundary.
 * 2. The Revolve builds from the detached profile, as from a loose face.
 * 3. {@link joinNeighborsToSolid} joins each neighbor's edge onto the
 *    solid's edge that now lies along it, as a new use of that edge
 *    (ADR-110 D3, `joinRecordedUse`). A shared edge on the axis sweeps to
 *    a pole, leaving no edge to join: the neighbor keeps it open.
 *
 * Only a sheet: a profile whose faces around it close a shell (a piece of
 * a solid's face), or that shares an edge another solid's faces also use,
 * is still refused (`profile-shares-edges`).
 * @internal
 */
import { meshUnionOfParts } from './DisjointShells';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceHasSharedEdge, radialEdgeOpsOrNull } from './RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';

/** A copy of `mesh`, ids kept, with the entities `drop` names removed. */
function copyWithout(mesh: HalfEdgeMesh, drop: ReadonlySet<string>): HalfEdgeMesh {
    const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
    copy.fromJSON(mesh.toJSON());
    if (drop.size > 0) copy.deleteEntities(new Set(drop));
    return copy;
}

/**
 * Whether `face` (a profile some of whose outline edges have a face across
 * them) can be revolved as a piece of an open sheet: no holes, no edge
 * with a stored radial ring, and the faces joined to it across edges do
 * not close a shell (some edge among them has no face on one side). The
 * join afterwards needs the radial ring's operations loaded.
 * @internal
 */
export function sharedProfileIsSheetPiece(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0 || faceHasSharedEdge(face) || !radialEdgeOpsOrNull()) return false;
    const seen = new Set<Face>([face]);
    const queue = [face];
    let open = false;
    while (queue.length) {
        const f = queue.pop()!;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (h.radialNext || h.twin?.radialNext) return false;
            const g = h.twin?.face;
            if (!g) { open = true; continue; }
            if (!seen.has(g)) { seen.add(g); queue.push(g); }
        }
    }
    return open;
}

/**
 * What {@link detachSharedProfile} made: the profile as the mesh now
 * holds it (its id kept), and the ids of the neighbors' halves of the
 * edges it shared.
 * @internal
 */
export interface DetachedProfile {
    face: Face;
    neighborHalfIds: string[];
}

/**
 * Give `face` edges and corners of its own, apart from the faces across
 * its outline (see the module). Nothing moves. `null` when the face is
 * gone after the split (it should not be).
 * @internal
 */
export function detachSharedProfile(mesh: HalfEdgeMesh, face: Face): DetachedProfile | null {
    const loop = mesh.getFaceHalfEdges(face, 'all');
    const neighborHalfIds = loop.filter((h) => h.twin?.face).map((h) => h.twin!.id);
    const halves = new Set<string>();
    const corners = new Set<string>();
    for (const h of loop) {
        halves.add(h.id);
        corners.add(h.vertex.id);
        if (h.twin) { halves.add(h.twin.id); corners.add(h.twin.vertex.id); }
    }
    // The rest: all but the face, its edges no other face uses, and the
    // corners only those edges reach.
    const dropRest = new Set<string>([face.id]);
    for (const h of loop) {
        if (h.twin?.face) continue;
        dropRest.add(h.id);
        if (h.twin) dropRest.add(h.twin.id);
    }
    const reached = new Set<string>();
    for (const h of mesh.halfEdges.values()) if (!dropRest.has(h.id)) reached.add(h.vertex.id);
    for (const id of corners) if (!reached.has(id)) dropRest.add(id);
    // The profile alone, with both halves of each of its edges.
    const dropOthers = new Set<string>();
    for (const id of mesh.faces.keys()) if (id !== face.id) dropOthers.add(id);
    for (const id of mesh.halfEdges.keys()) if (!halves.has(id)) dropOthers.add(id);
    for (const id of mesh.vertices.keys()) if (!corners.has(id)) dropOthers.add(id);
    mesh.fromJSON(meshUnionOfParts(copyWithout(mesh, dropRest), [copyWithout(mesh, dropOthers)]).toJSON());
    const detached = mesh.faces.get(face.id);
    return detached ? { face: detached, neighborHalfIds } : null;
}

/**
 * After the Revolve built from a detached profile: join each neighbor's
 * half `neighborHalfIds` names onto the edge of the faces `made` that
 * lies along it (straight edges; the solid's edge may run past the
 * neighbor's, and is split for it). A neighbor's edge with no such edge
 * (one on the axis, swept to a pole) stays open. Returns how many were
 * joined.
 * @internal
 */
export function joinNeighborsToSolid(mesh: HalfEdgeMesh, neighborHalfIds: readonly string[], made: ReadonlySet<string>): number {
    const ops = radialEdgeOpsOrNull();
    if (!ops) return 0;
    let joined = 0;
    for (const id of neighborHalfIds) {
        const c = mesh.halfEdges.get(id);
        if (!c?.twin || !c.face || c.twin.face || c.curve.type !== 'line') continue;
        const p = c.twin.vertex.position, q = c.vertex.position;
        let target: HalfEdge | null = null;
        for (const fid of made) {
            const f = mesh.faces.get(fid);
            if (!f) continue;
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                if (h.curve.type !== 'line' || !h.twin?.face) continue;
                const a = h.twin.vertex.position, b = h.vertex.position;
                const len = a.distanceTo(b);
                if (!(len > 0)) continue;
                const d = b.clone().sub(a).divideScalar(len);
                const off = (x: typeof p) => { const w = x.clone().sub(a); return w.addScaledVector(d, -w.dot(d)).length(); };
                const t = (x: typeof p) => x.clone().sub(a).dot(d);
                const tol = TOLERANCES.radialJoinRel * Math.max(1, len, a.length(), b.length());
                if (off(p) <= tol && off(q) <= tol && t(p) >= -tol && t(p) <= len + tol && t(q) >= -tol && t(q) <= len + tol) {
                    target = h;
                    break;
                }
            }
            if (target) break;
        }
        if (!target) continue;
        c.attachedToEdgeId = target.id;
        if (ops.joinRecordedUse(mesh, c)) joined++;
        else { c.attachedToEdgeId = undefined; if (c.twin) c.twin.attachedToEdgeId = undefined; }
    }
    return joined;
}
