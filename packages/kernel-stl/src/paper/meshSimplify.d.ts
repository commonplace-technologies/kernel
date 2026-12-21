import { type TriMesh } from './paperMesh';
/** @internal */
export interface SimplifySettings {
    /** The largest distance the result may stand from the input, either way, at any point. */
    maxDeviation: number;
    /** No edge a collapse changes may end longer than this, unless it was already. */
    maxEdge: number;
    /** The angle in degrees between two triangles' normals past which an edge is sharp. */
    sharpAngle: number;
    /** Stop once the result has this many triangles or fewer. */
    targetTriangles?: number;
}
/** @internal */
export interface SimplifyRun {
    mesh: TriMesh;
    /** Per input vertex, the result triangle nearest it. */
    corners: Int32Array;
    /** Per input triangle, the result triangle nearest its centroid. */
    triangles: Int32Array;
    /** The largest distance between the input and the result, either way, at any point, and between their open edges: never under the true one. */
    largestDistance: number;
}
/**
 * Simplify `input` within `settings`: the result, the input vertices' and
 * triangles' nearest result triangles, and the measured largest distance.
 * @internal
 */
export declare function simplifyTriMesh(input: TriMesh, settings: SimplifySettings): SimplifyRun;
