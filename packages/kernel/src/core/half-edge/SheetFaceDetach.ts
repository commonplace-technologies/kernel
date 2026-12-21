/**
 * A loose face of a sheet that is joined to a solid's edges (a Skin
 * between two edges of a box, a sheet standing on a box's edge: each of
 * its edges a use of the solid's edge in a stored radial ring, ADR-110),
 * given edges and corners of its own.
 *
 * A push of a loose face builds a slab from it (`sketch-cap`). Where the
 * face is joined to a solid's edge, the slab's wall at that edge and its
 * bottom are one use of the edge, so they must lie next to each other
 * about it. When a face of the solid lies between them, the slab runs
 * into the solid there (a Skin across the inside of a box), and the ring
 * cannot hold the slab: the push was undone (`offset.invalid-result`).
 * The push then builds the slab from the face detached here, a solid of
 * its own, and joins it to the solid it ran into (`PushJoinsSolids`).
 *
 * @module
 */
import { meshUnionOfParts } from './DisjointShells';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

/** Every half-edge of `face`'s loops. */
function loopHalfEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return mesh.getFaceHalfEdges(face, 'all');
}

/**
 * Whether an edge of `face` is a use of an edge another face also uses
 * (a stored radial ring).
 * @internal
 */
export function sheetFaceJoined(mesh: HalfEdgeMesh, face: Face): boolean {
    return loopHalfEdges(mesh, face).some((h) => !!h.radialNext || !!h.twin?.radialNext);
}

/** A copy of `mesh`, ids kept, with the entities `drop` names removed. */
function copyWithout(mesh: HalfEdgeMesh, drop: ReadonlySet<string>): HalfEdgeMesh {
    const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
    copy.fromJSON(mesh.toJSON());
    if (drop.size > 0) copy.deleteEntities(new Set(drop));
    return copy;
}

/**
 * Give `face` (a face no other face borders across a twin: a loose face,
 * `isSketchFace`) edges and corners of its own, apart from the faces it
 * shared them with; nothing moves. Returns the face as the mesh now holds
 * it (its id kept), or `null` when it is gone.
 * @internal
 */
export function detachSheetFace(mesh: HalfEdgeMesh, face: Face): Face | null {
    const own = new Set<string>([face.id]);
    const corners = new Set<string>();
    for (const h of loopHalfEdges(mesh, face)) {
        own.add(h.id);
        corners.add(h.vertex.id);
        if (h.twin) { own.add(h.twin.id); corners.add(h.twin.vertex.id); }
    }
    // A corner only the face reaches goes with it.
    const shared = new Set<string>();
    for (const h of mesh.halfEdges.values()) if (!own.has(h.id)) shared.add(h.vertex.id);
    const rest = new Set(own);
    for (const id of corners) if (!shared.has(id)) rest.add(id);
    const alone = new Set<string>();
    for (const id of mesh.faces.keys()) if (id !== face.id) alone.add(id);
    for (const id of mesh.halfEdges.keys()) if (!own.has(id)) alone.add(id);
    for (const id of mesh.vertices.keys()) if (!corners.has(id)) alone.add(id);
    mesh.fromJSON(meshUnionOfParts(copyWithout(mesh, rest), [copyWithout(mesh, alone)]).toJSON());
    return mesh.faces.get(face.id) ?? null;
}
