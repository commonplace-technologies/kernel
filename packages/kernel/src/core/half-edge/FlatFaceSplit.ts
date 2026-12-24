/**
 * The split of a flat face by a straight line between two of its vertices,
 * through its plane's arrangement (plan 080 P8). A curved face, a plane
 * the arrangement declines and a mesh used before the arrangement has
 * loaded are split by region (`HalfEdgeMesh.splitFace`).
 * @internal
 */
import { LINE_CURVE, type EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

type FlatFaceSplit = (mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex, curve: EdgeCurve) => HalfEdge | null;
let flatFaceSplit: FlatFaceSplit | null = null;

/** @internal The arrangement registers its split when it loads. */
export function registerFlatFaceSplit(split: FlatFaceSplit): void {
    flatFaceSplit = split;
}

/**
 * Split `face` along `curve` (a straight line by default) from `a` to `b`,
 * and return the half-edge that leaves `a` along it, or `null` with the
 * mesh as it was: the face is left to the split by region. The face stays
 * with the piece on the curve's right; the other is a new face.
 * @internal
 */
export function splitFlatFace(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex, curve: EdgeCurve = LINE_CURVE): HalfEdge | null {
    return flatFaceSplit?.(mesh, face, a, b, curve) ?? null;
}

/**
 * {@link splitFlatFace} along a straight line, or the split by region.
 * @internal
 */
export function splitFaceByLine(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex): HalfEdge {
    return (mesh.findHalfEdge(a, b) ? null : splitFlatFace(mesh, face, a, b)) ?? mesh.splitFace(face, a, b);
}
