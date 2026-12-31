import type { SurfaceDef } from '@commonplace-technologies/kernel/step-support';
import type { Vector3Like } from '@commonplace-technologies/kernel/step-support';
/**
 * A surface `fitSurface` fits: a plane, cylinder, cone, sphere or torus,
 * in the kernel's own surface terms (`SurfaceDef`, as `KernelQuery`'s
 * `faceSurface` reads a face's surface). Planes, cylinders and cones are
 * paper surfaces (developable: they unfold flat without stretching);
 * spheres and tori are not.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FittedSurface = Extract<SurfaceDef, {
    kind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus';
}>;
/**
 * A patch of a triangle mesh to fit: its corners, and its triangles as
 * three indices into `points` each, counterclockwise seen from the side
 * the patch faces (as an STL file winds them). The triangles' normals
 * steer the first estimate of a curved surface and pick which way a
 * plane's normal points.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SurfaceFitPatch {
    /** The patch's corners. */
    readonly points: readonly Vector3Like[];
    /** The patch's triangles, three indices into `points` each, counterclockwise seen from the front. */
    readonly triangles: readonly (readonly [number, number, number])[];
}
/**
 * How `fitSurface` fits: the kind of surface; the objective, `'least-squares'`
 * (the default: the sum of the corners' squared distances is least),
 * `'minimax'` (the largest distance of a corner is least, so that a fit
 * meant to hold every corner within a gap holds as many as it can) or
 * `'estimate'` (the closed-form first estimate, not refined: a small
 * fraction of the time of a least-squares fit, and a looser one, for a
 * host that ranks many candidate patches and fits only the ones it keeps);
 * and a surface of the same kind to refine from instead of estimating one,
 * such as the fit of a smaller part of the patch (with `'estimate'`, it is
 * returned as it is).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SurfaceFitOptions {
    /** The kind of surface to fit. */
    readonly kind: FittedSurface['kind'];
    /** What the fit makes least. Default `'least-squares'`. */
    readonly objective?: 'least-squares' | 'minimax' | 'estimate';
    /** A surface of the same kind to refine from. */
    readonly start?: FittedSurface;
}
/**
 * A fitted surface and how well it fits: the largest distance of a patch
 * corner from it and the root-mean-square distance, in the points' unit.
 * `fitted` is always true: the surface was fitted to sampled points, not
 * read from a model, and its parameters are only as good as the samples.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SurfaceFit {
    /** The fitted surface. */
    readonly surface: FittedSurface;
    /** The objective it was fitted to. */
    readonly objective: 'least-squares' | 'minimax' | 'estimate';
    /** The largest distance of a patch corner from the surface. */
    readonly largestDistance: number;
    /** The root-mean-square distance of the patch corners from the surface. */
    readonly rmsDistance: number;
    /** Always `true`: the surface was fitted to samples, not read from a model. */
    readonly fitted: true;
}
/**
 * Fit one surface of `options.kind` to a patch of a triangle mesh. A
 * curved kind is first estimated in closed form from the triangles'
 * normals, then refined by Levenberg–Marquardt least squares on the
 * corners' true distances (Lukács, Marshall and Martin, 1998); a plane is
 * the principal component analysis of the corners. With
 * `objective: 'minimax'` that fit is refined further by the Pólya
 * algorithm (Lp fits for p = 4 up to 256, each by Gauss–Newton steps)
 * toward the least largest distance; the result is never farther off
 * than the least-squares fit. With `objective: 'estimate'` the first
 * estimate is returned as it is (a plane's is already its least-squares
 * fit). Returns null when the patch says nothing about that
 * kind: fewer than three corners, normals all one way for a cylinder, a
 * torus that would cross its own axis, a cone whose radius changes across
 * the corners by no more than their rms distance from it (the patch reads
 * a cylinder, and the cone's apex is wherever the fit left it). Throws a `RangeError` on a corner
 * that is not finite or an index outside `points`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export declare function fitSurface(patch: SurfaceFitPatch, options: SurfaceFitOptions): SurfaceFit | null;
/**
 * The largest distance of any of `points` from `surface`, in their unit.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export declare function largestSurfaceDistance(surface: FittedSurface, points: readonly Vector3Like[]): number;
