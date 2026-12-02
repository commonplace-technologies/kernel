/**
 * Faces a soup states twice, found by the validator after the coplanar
 * merge (rule 36b: two faces of one component on one boundary and one
 * region), and which of each pair to leave out so the shell no longer
 * lies on itself.
 *
 * A soup states one region twice when two pieces of the source share it:
 * two solids written touching along a face, or a sheet of no thickness
 * with both sides written. The copies are often triangulated differently
 * (each solid's own), so no triangle repeats another and
 * `repeatedTriangles` does not see them; once the
 * builder merges the coplanar triangles, the two merged faces have one
 * boundary.
 *
 * The builder cuts a soup at every edge more than two triangles share,
 * so where two touching solids share a wall, the wall's two copies come
 * out as a piece of their own, joined only to each other. One of the two
 * is kept, an open sheet: the region is read once, never refused. (Exact
 * repeats are canceled before the cut, where the solids beside them still
 * join: `repeatedTriangles`.)
 * @internal
 */
import type { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';

const RULE_36B = /^Faces (\S+) and (\S+): \[rule36\] coincident in one shell/;

/**
 * The ids of the faces to leave out for the rule-36b pairs `errors` names: the second of each pair.
 * @internal
 */
export function twiceStatedFaces(mesh: HalfEdgeMesh, errors: readonly string[]): Set<string> {
    const out = new Set<string>();
    for (const err of errors) {
        const m = RULE_36B.exec(err);
        if (!m || !mesh.faces.has(m[1]) || !mesh.faces.has(m[2]) || out.has(m[1])) continue;
        out.add(m[2]);
    }
    return out;
}
