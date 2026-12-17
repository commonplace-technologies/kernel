/**
 * Giving a face an id it should keep. An edit that rebuilds or cuts a face
 * can leave the face's id on the wrong piece, or on none: these helpers
 * move it to the face that stands for it once the edit knows which that
 * is (`FaceLineage.ts` records where pieces came from).
 *
 * An id is a name other faces and edges can hold: a `host-patch` face
 * names its host, a `surface-trim` edge the face it trims. A face so
 * named keeps its id, and no face takes the id of one so named: the name
 * would then point at another face.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * The face ids `mesh` names inside itself: hosts of `host-patch` faces and
 * of edges that trim a face.
 * @internal
 */
export function faceIdsNamedInMesh(mesh: HalfEdgeMesh): Set<string> {
    const out = new Set<string>();
    for (const f of mesh.faces.values()) if (f.surface.kind === 'host-patch') out.add(f.surface.hostFaceId);
    for (const h of mesh.halfEdges.values()) if ('hostFaceId' in h.curve && typeof h.curve.hostFaceId === 'string') out.add(h.curve.hostFaceId);
    return out;
}

/**
 * Give faces of `mesh` new ids: `renames` holds each face with the id it
 * is to take. A rename is skipped where the face is not in `mesh`, where
 * another face keeps the id it would take, or where `named` (from
 * {@link faceIdsNamedInMesh}) holds either id. The faces keep their order
 * in `mesh.faces`: much of the kernel reads faces in that order, and a
 * face renamed must not move to the end of it. Returns each face renamed,
 * with its id before.
 * @internal
 */
export function giveFaceIds(mesh: HalfEdgeMesh, renames: ReadonlyMap<Face, string>, named: ReadonlySet<string>): Map<Face, string> {
    const done = new Map<Face, string>();
    const leaving = new Set<string>();
    for (const [face, id] of renames) if (face.id !== id && mesh.faces.get(face.id) === face) leaving.add(face.id);
    const taken = new Set<string>();
    for (const [face, id] of renames) {
        if (face.id === id || mesh.faces.get(face.id) !== face) continue;
        if ((mesh.faces.has(id) && !leaving.has(id)) || taken.has(id)) continue;
        if (named.has(face.id) || named.has(id)) continue;
        taken.add(id);
        done.set(face, face.id);
    }
    if (done.size === 0) return done;
    // A face whose id another face takes, and that is not renamed itself, keeps it: the other is skipped.
    for (let changed = true; changed;) {
        changed = false;
        for (const [face] of done) {
            const holder = mesh.faces.get(renames.get(face)!);
            if (holder && !done.has(holder)) { done.delete(face); changed = true; }
        }
    }
    if (done.size === 0) return done;
    const order = [...mesh.faces.values()];
    for (const [face] of done) mesh.spatialIndex.remove(face.id);
    for (const [face] of done) face.id = renames.get(face)!;
    mesh.faces.clear();
    for (const f of order) mesh.faces.set(f.id, f);
    for (const [face] of done) mesh.reindexFace(face);
    return done;
}

/**
 * Give half-edges of `mesh` new ids: `renames` holds each half-edge with
 * the id it is to take. A rename is skipped where the half-edge is not in
 * `mesh` or another half-edge holds the id. The half-edges keep their
 * order in `mesh.halfEdges`, as {@link giveFaceIds} keeps the faces'.
 * Returns how many were renamed.
 * @internal
 */
export function giveHalfEdgeIds(mesh: HalfEdgeMesh, renames: ReadonlyMap<HalfEdge, string>): number {
    const done = new Map<HalfEdge, string>();
    const taken = new Set<string>();
    for (const [h, id] of renames) {
        if (h.id === id || mesh.halfEdges.get(h.id) !== h || mesh.halfEdges.has(id) || taken.has(id)) continue;
        taken.add(id);
        done.set(h, id);
    }
    if (done.size === 0) return 0;
    const order = [...mesh.halfEdges.values()];
    for (const [h] of done) mesh.spatialIndex.remove(h.id);
    for (const [h, id] of done) h.id = id;
    mesh.halfEdges.clear();
    for (const h of order) mesh.halfEdges.set(h.id, h);
    for (const [h] of done) mesh.reindexEdgePair(h);
    return done.size;
}
