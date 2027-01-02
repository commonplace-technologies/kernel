/**
 * Whether a skin between rails of two separate parts brings faces that lie
 * on each other into one part: two solids touching face to face (a box
 * and its mirror copy set against it) stay apart (the 12-19 ruling on
 * touching solids), and a face joining them makes one shell in which the
 * two touching faces coincide (validator rule 36b; fuzz hunt bucket
 * e371f566fe, a skin from the lower box's bottom edge to the upper box's
 * top edge). Read before the skin is built ({@link laidPairsIfJoined}) and
 * after it ({@link joinsLaidFaces}).
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { coincidentFacesImplOrNull } from './CoincidentFacesCore';
import { collectVertexFans } from './RadialRingCore';

/**
 * Whether `to` is reached from `from` along edges with a face on a side,
 * through every fan at each vertex: rule 36's parts (a wire does not join
 * them). O(size of `from`'s part).
 */
function reaches(mesh: HalfEdgeMesh, from: Vertex, to: Vertex): boolean {
    const seen = new Set<Vertex>([from]);
    const stack = [from];
    while (stack.length > 0) {
        const v = stack.pop()!;
        if (v === to) return true;
        for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'laidPairsIfJoined').flat()) {
            if (!h.face && !h.twin?.face) continue;
            const w = h.vertex;
            if (!seen.has(w)) { seen.add(w); stack.push(w); }
        }
    }
    return false;
}

/**
 * The faces lying on each other now (rule 36b's pairs, as keys), when the
 * rails are in separate parts a skin would join; `null` when they are in
 * one part already or the reading has not loaded (the validator then
 * reads the result).
 * @internal
 */
export function laidPairsIfJoined(mesh: HalfEdgeMesh, railA: HalfEdge, railB: HalfEdge): Set<string> | null {
    const impl = coincidentFacesImplOrNull();
    if (!impl || reaches(mesh, railA.vertex, railB.vertex)) return null;
    return new Set(impl.coincidentFacePairs(mesh).map(key));
}

/**
 * The faces lying on each other now (rule 36b's pairs, as keys), whatever
 * parts the rails are in; `null` when the reading has not loaded. A skin
 * whose rulings are both edges already there closes on four edges that
 * may bound a face already: read before it is built.
 * @internal
 */
export function laidPairs(mesh: HalfEdgeMesh): Set<string> | null {
    const impl = coincidentFacesImplOrNull();
    return impl ? new Set(impl.coincidentFacePairs(mesh).map(key)) : null;
}

/**
 * Whether the mesh now holds a pair of faces lying on each other that
 * `before` ({@link laidPairsIfJoined}) did not.
 * @internal
 */
export function joinsLaidFaces(mesh: HalfEdgeMesh, before: ReadonlySet<string>): boolean {
    const impl = coincidentFacesImplOrNull();
    return !!impl && impl.coincidentFacePairs(mesh).some((p) => !before.has(key(p)));
}

function key([a, b]: [string, string]): string {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
}
