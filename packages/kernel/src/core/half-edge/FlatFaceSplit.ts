/**
 * The split of a flat face by a straight line between two of its vertices,
 * through its plane's arrangement (plan 080 P8). A curved face, a plane
 * the arrangement declines and a mesh used before the arrangement has
 * loaded are split by region (`HalfEdgeMesh.splitFace`).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

type FlatFaceSplit = (mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex) => boolean;
let flatFaceSplit: FlatFaceSplit | null = null;

/** @internal The arrangement registers its split when it loads. */
export function registerFlatFaceSplit(split: FlatFaceSplit): void {
    flatFaceSplit = split;
}

/**
 * Split `face` along the line from `a` to `b`, and return the half-edge
 * that leaves `a` along it. The face stays with the piece on the line's
 * right; the other is a new face.
 * @internal
 */
export function splitFaceByLine(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex): HalfEdge {
    if (flatFaceSplit && !mesh.findHalfEdge(a, b) && flatFaceSplit(mesh, face, a, b)) {
        const h = mesh.findHalfEdge(a, b);
        if (h) return h;
    }
    return mesh.splitFace(face, a, b);
}
