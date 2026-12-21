/**
 * Fitting one surface to a region of an STL mesh.
 *
 * Each kind is first estimated in closed form from the triangles' normals,
 * then refined by Levenberg–Marquardt least squares on the true (not
 * algebraic) distances of the region's vertices, the geometric fit of
 * Lukács, Marshall and Martin (1998):
 *
 * - **Plane.** Principal component analysis of the vertices: the normal
 *   is the eigenvector of their covariance with the least eigenvalue.
 * - **Sphere.** Every normal line passes through the center: the point
 *   nearest them all, in least squares.
 * - **Cylinder.** Every normal is square to the axis: the axis is the
 *   eigenvector of `Σ n nᵀ` with the least eigenvalue. The vertices seen
 *   down the axis lie on a circle (Kåsa's circle fit).
 * - **Cone.** Every normal makes the same angle with the axis: the axis
 *   is the eigenvector of the normals' covariance with the least
 *   eigenvalue. Every tangent plane passes through the apex: the point
 *   nearest them all.
 * - **Torus.** Every normal line meets the axis. In Plücker coordinates
 *   that is one linear condition per line, so the axis is the least
 *   eigenvector of a 6 × 6 matrix; the vertices in the meridian plane lie
 *   on the tube's circle.
 *
 * The caller accepts a fit only when every vertex of the region lies
 * within its tolerance of the surface (`maxDeviation`).
 * @internal
 */
import { type V3 } from './stlMath';
import { type FitSurface, type FitSurfaceType } from './stlSurface';
/**

 * What a fit reads: the region's vertices, and its triangles' centroids, unit normals and areas.

 * @internal

 */
export interface FitSample {
    points: V3[];
    centroids: V3[];
    normals: V3[];
    areas: number[];
}
/**

 * The largest distance of a point of `points` from `s`.

 * @internal

 */
export declare function maxDeviation(s: FitSurface, points: readonly V3[]): number;
/**
 * Fit a surface of kind `type` to the sample, refined from `start` when
 * given (a fit of a smaller part of the region), or null when the sample
 * says nothing about that kind (too few points, normals all one way for a
 * cylinder, a torus that crosses its own axis). With `refined` false, the
 * closest of the closed-form estimates as it is, without the
 * Levenberg–Marquardt refinement.
 * @internal
 */
export declare function fitSurface(type: FitSurfaceType, sample: FitSample, size: number, start?: FitSurface, reach?: number, refined?: boolean): FitSurface | null;
/**
 * At most {@link STL_FIT_SAMPLE_POINTS} of the points, evenly spread through the list.
 * @internal
 */
export declare function subsample(points: readonly V3[]): V3[];
/** @internal */
export interface Parameterized {
    x0: number[];
    make: (x: number[]) => FitSurface | null;
    row: (x: number[], f: FitSurface, p: V3, J: Float64Array, at: number) => number;
}
/**
 * The surface as parameters near `s`: lengths first, then any angles. An
 * axis moves by two small turns about the two directions square to it, a
 * point on a cylinder's axis only square to it. A cone turns about its
 * apex, or, given points to be `levelWith`, about the point of its axis
 * level with them (which moves only square to the axis, its radius there a
 * length). `row` is the distance of a point from the surface at `x`, and
 * writes its derivatives by each
 * parameter into `J` from `at` (the slope of the distance by the
 * surface's center, axis and sizes, carried through the parameters by the
 * chain rule). A plane moves along its normal and turns its normal.
 * @internal
 */
export declare function parameterize(s: FitSurface, levelWith?: readonly V3[]): Parameterized;
