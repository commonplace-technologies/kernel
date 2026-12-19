/**
 * Bounded mesh simplification as the STL package exports it: a triangle
 * mesh to fewer triangles within a stated distance of it, for a host that
 * fits a scanned mesh (`paperFit`'s `simplify` option runs it first).
 * Declared here under the names the package gives them.
 */
import { simplifyTriMesh } from './io/stl/paper/meshSimplify';
import type { TriMesh } from './io/stl/paper/paperMesh';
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
export function simplifyMesh(patch: SurfaceFitPatch, options: SimplifyMeshOptions): SimplifyMeshResult {
    checkSimplifyOptions(options, 'simplifyMesh');
    const { mesh, at } = weldPatch(patch, 'simplifyMesh');
    const run = simplifyTriMesh(mesh, {
        maxDeviation: options.maxDeviation, maxEdge: options.maxEdge,
        sharpAngle: options.sharpDegrees ?? 30, targetTriangles: options.targetTriangles,
    });
    const points = [];
    for (let i = 0; i < run.mesh.pos.length; i += 3) points.push({ x: run.mesh.pos[i], y: run.mesh.pos[i + 1], z: run.mesh.pos[i + 2] });
    const triangles: [number, number, number][] = [];
    for (let i = 0; i < run.mesh.tri.length; i += 3) triangles.push([run.mesh.tri[i], run.mesh.tri[i + 1], run.mesh.tri[i + 2]]);
    return { patch: { points, triangles }, corners: Int32Array.from(at, (v) => run.corners[v]), largestDistance: run.largestDistance };
}

/**
 * The checks on `simplifyMesh`'s options, shared with `paperFit`'s `simplify`.
 * @internal
 */
export function checkSimplifyOptions(o: Omit<SimplifyMeshOptions, 'sharpDegrees'> & { sharpDegrees?: number }, who: string): void {
    if (!(o.maxDeviation > 0) || !Number.isFinite(o.maxDeviation)) throw new RangeError(`${who}: maxDeviation must be a positive number`);
    if (!(o.maxEdge > 0)) throw new RangeError(`${who}: maxEdge must be a positive number`);
    if (o.sharpDegrees !== undefined && !(o.sharpDegrees >= 0 && o.sharpDegrees <= 180)) throw new RangeError(`${who}: sharpDegrees must be from 0 to 180`);
    if (o.targetTriangles !== undefined && !(Number.isInteger(o.targetTriangles) && o.targetTriangles >= 0)) throw new RangeError(`${who}: targetTriangles must be a whole number, 0 or more`);
}

/**
 * The patch welded at equal corners: the mesh, and each input point's vertex.
 * @internal
 */
export function weldPatch(patch: SurfaceFitPatch, who: string): { mesh: TriMesh; at: number[] } {
    const index = new Map<string, number>(), at: number[] = [], pos: number[] = [];
    for (let i = 0; i < patch.points.length; i++) {
        const p = patch.points[i];
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) throw new RangeError(`${who}: point ${i} is not finite`);
        const key = `${p.x},${p.y},${p.z}`;
        let j = index.get(key);
        if (j === undefined) { j = pos.length / 3; index.set(key, j); pos.push(p.x, p.y, p.z); }
        at.push(j);
    }
    const tri: number[] = [];
    for (const t of patch.triangles) {
        for (const k of t) if (!(Number.isInteger(k) && k >= 0 && k < at.length)) throw new RangeError(`${who}: triangle index ${k} is outside the points`);
        tri.push(at[t[0]], at[t[1]], at[t[2]]);
    }
    return { mesh: { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) }, at };
}
