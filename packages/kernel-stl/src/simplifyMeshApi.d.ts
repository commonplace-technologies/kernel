import type { TriMesh } from './paper/paperMesh';
import type { SurfaceFitPatch } from './surfaceFitApi';
/**
 * How `simplifyMesh` simplifies: `maxDeviation`, the largest distance the
 * result may stand from the mesh, either way, at any point, in the
 * points' unit; `maxEdge`, the longest edge the simplifier may make (an
 * edge of the mesh already longer may stay); `sharpDegrees`, the angle in
 * degrees between two triangles' normals past which an edge is sharp and
 * keeps its line (30 by default, as `paperFit`'s); and `targetTriangles`,
 * a triangle count to stop at, if reached before the bounds stop it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SimplifyMeshOptions {
    /** The largest distance the result may stand from the mesh, either way, at any point, in the points' unit. */
    readonly maxDeviation: number;
    /** The longest edge the simplifier may make, in the points' unit. */
    readonly maxEdge: number;
    /** The angle between two triangles' normals, in degrees, past which an edge is sharp and keeps its line. Default 30. */
    readonly sharpDegrees?: number;
    /** A triangle count to stop at. Default: none; the bounds alone stop it. */
    readonly targetTriangles?: number;
}
/**
 * What `simplifyMesh` returns: `patch`, the simplified mesh (its corners
 * welded, and manifold where the input was); `corners`, for each of the
 * input's points, the index of the result triangle nearest it; and
 * `largestDistance`, how far the result stands from the input, measured
 * at every point, both ways, and between the two meshes' open edges:
 * never under the true distance, and at most `maxDeviation`. Where no
 * simplification holds within `maxDeviation`, `patch` is the input,
 * welded, and `largestDistance` is 0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SimplifyMeshResult {
    /** The simplified mesh. */
    readonly patch: SurfaceFitPatch;
    /** For each input point, the index of the result triangle nearest it. */
    readonly corners: Int32Array;
    /** How far the result stands from the input, either way, at any point: at most `maxDeviation`. */
    readonly largestDistance: number;
}
/**
 * Simplify a triangle mesh within a bound: edges are collapsed in order
 * of the Garland–Heckbert quadric error metric (Garland and Heckbert,
 * 1997), open and sharp edges held to their lines by constraint planes,
 * each collapse checked by the link condition (Dey, Edelsbrunner, Guha
 * and Nekhayev, 1999), for triangles turned past `sharpDegrees` or
 * squeezed to slivers, and against `maxEdge` and `maxDeviation`; it stops
 * when no collapse is left within them, or at `targetTriangles`. The
 * result is then measured against the input at every point, both ways,
 * by branch and bound on a Lipschitz bound (as `paperFit` measures), so
 * `largestDistance` is measured, not estimated from the quadrics.
 * Triangles share corners by index; a triangle soup is welded at corners
 * that are equal. A point that is not finite, or a triangle index outside
 * the points, is a `RangeError`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export declare function simplifyMesh(patch: SurfaceFitPatch, options: SimplifyMeshOptions): SimplifyMeshResult;
/**
 * The checks on `simplifyMesh`'s options, shared with `paperFit`'s `simplify`.
 * @internal
 */
export declare function checkSimplifyOptions(o: Omit<SimplifyMeshOptions, 'sharpDegrees'> & {
    sharpDegrees?: number;
}, who: string): void;
/**
 * The patch welded at equal corners: the mesh, and each input point's vertex.
 * @internal
 */
export declare function weldPatch(patch: SurfaceFitPatch, who: string): {
    mesh: TriMesh;
    at: number[];
};
