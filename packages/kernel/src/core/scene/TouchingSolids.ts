/**
 * The solids that touch a face's own solid along an edge or at a corner:
 * which they are, and giving the face's side corners of its own, so a push
 * of the face leaves them as they were.
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, meshUnionOfParts, sketchPartOf, solidPartOf } from '../half-edge/DisjointShells';
import { collectShellFaces } from '../half-edge/ShellParts';
import { facesAround } from './RuledStanding';

/**
 * The other closed solids of `mesh` a corner of `face` also bounds: a
 * solid that touches the face's own along an edge or at a corner (a
 * stored radial ring). Moving the face in place moves its corners, so it
 * would drag such a solid's corner with them and change a body the push
 * never touched. Empty when there is none. A sheet joined to the solid's
 * edge is not one: it is carried with the move (ADR-110 Q6).
 * @internal
 */
export function solidsSharingCorners(mesh: HalfEdgeMesh, face: Face): Set<string>[] {
    if (!face.outerLoop) return [];
    const shell = new Set(collectShellFaces(face.outerLoop));
    const outside = new Set<string>();
    for (const f of facesAround(mesh.getFaceVertices(face, 'outer'))) if (!shell.has(f)) outside.add(f.id);
    if (outside.size === 0) return [];
    return findSolidShells(mesh).solids.filter((s) => !s.has(face.id) && [...outside].some((id) => s.has(id)));
}

/**
 * Gives `face`'s side of `mesh` corners and edges of its own where it
 * shares them with the closed solids `others`: those solids are drawn
 * afresh beside everything else (ids kept, but for their shared corners
 * and edges). Nothing moves. Returns the face as the mesh now holds it
 * (`null` if it is gone).
 * @internal
 */
export function separateSolids(mesh: HalfEdgeMesh, face: Face, others: readonly Set<string>[]): Face | null {
    const own = sketchPartOf(mesh, others);
    if (!own) return face;
    mesh.fromJSON(meshUnionOfParts(own, [solidPartOf(mesh, others)]).toJSON());
    return mesh.faces.get(face.id) ?? null;
}
