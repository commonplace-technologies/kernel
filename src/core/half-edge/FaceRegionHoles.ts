/**
 * Where `rebuildFaceRegion` puts a hole no wire joins to an outline: in
 * the part whose outline holds it, tested at a point of the hole.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

/**
 * May the outline `outline` hold the hole `hole`? Not when the outline is
 * the hole's own ring run the other way (a ring of wires just closed: the
 * face inside it and the hole it leaves share every edge, and the hole's
 * corners are on that outline, so a point test cannot tell them apart).
 * An outline that shares only some edges with the hole (a chord that
 * divided an opening, then became a side of a new face drawn over part
 * of it) can hold it, and is tested like any other.
 * @internal
 */
export function mayHoldHole(outline: readonly HalfEdge[], hole: readonly HalfEdge[]): boolean {
    const sides = new Set(outline);
    return !hole.every((h) => h.twin !== null && sides.has(h.twin));
}

/**
 * The point of `hole` to test against `outline`. Where the hole meets the
 * outline, its corners there are on the boundary of more than one part:
 * the middle of a side of the hole that is not a side of the outline.
 * @internal
 */
export function holeSample(mesh: HalfEdgeMesh, outline: readonly HalfEdge[], hole: readonly HalfEdge[]): Vector3 {
    const sides = new Set(outline);
    const corners = new Set(outline.map((h) => h.vertex));
    const touches = hole.some((h) => corners.has(h.vertex));
    const side = touches ? hole.find((h) => h.twin !== null && !sides.has(h.twin)) : undefined;
    return side ? sampleHalfEdgeUniform(side, 3, mesh)[1] : hole[0].vertex.position;
}
