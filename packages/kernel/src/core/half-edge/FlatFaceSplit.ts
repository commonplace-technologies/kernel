/**
 * The split of a flat face by a line or curve between two of its vertices,
 * through its plane's arrangement (plan 080 P8). A curved face, a plane
 * the arrangement declines and a mesh used before the arrangement has
 * loaded are split by region (`HalfEdgeMesh.splitFace`).
 * @internal
 */
import { LINE_CURVE, type EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { turnLooseRingsToFace } from './LooseRingTurn';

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
 * {@link splitFlatFace}, or the split by region.
 * @internal
 */
export function splitFaceAlong(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex, curve: EdgeCurve = LINE_CURVE): HalfEdge {
    const split = splitFlatFace(mesh, face, a, b, curve);
    if (split) return split;
    turnLooseRingsToFace(mesh, face, [a, b]);
    return mesh.splitFace(face, a, b, curve);
}
