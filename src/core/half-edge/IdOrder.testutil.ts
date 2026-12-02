/**
 * A copy of a mesh whose entity ids sort in the REVERSE of the order they
 * were made in, everything else (positions, curves, the mesh's own order)
 * the same. A result read off the copy must match the original's: when it
 * does not, something breaks a tie by comparing id strings, which sort by
 * how the ids were drawn (a per-process counter gaining a digit, `_z`
 * after `_10`; a loaded document's UUIDs), not by anything in the model.
 */
import { HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * Load `mesh`'s copy with its ids reversed into `into` (a new mesh by
 * default); `idOf` maps an original id to the copy's.
 * @internal
 */
export function withReversedIds(
    mesh: HalfEdgeMesh,
    into: HalfEdgeMesh = new HalfEdgeMesh(),
): { mesh: HalfEdgeMesh; idOf: (id: string) => string } {
    const json = JSON.stringify(mesh.toJSON());
    // Each kind in the mesh's own order, each given an id that sorts
    // before the one made before it.
    const made = [...mesh.vertices.keys(), ...mesh.halfEdges.keys(), ...mesh.faces.keys()];
    const width = made.length.toString(36).length;
    const map = new Map(made.map((id, i) => [id, `reversed_${(made.length - i).toString(36).padStart(width, '0')}`]));
    into.fromJSON(JSON.parse(json.replace(/[\w-]+/g, (w) => map.get(w) ?? w)));
    return { mesh: into, idOf: (id) => map.get(id) ?? id };
}
