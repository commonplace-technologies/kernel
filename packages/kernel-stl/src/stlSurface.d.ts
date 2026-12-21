/**
 * The surfaces an STL region is fitted with: the plane, sphere, cylinder,
 * cone and torus, the surfaces of a STEP file's elementary geometry. Each
 * has a signed distance (positive on the side its natural normal points
 * to: up a plane's normal, away from the axis or center otherwise), the
 * unit normal there, and the nearest point on it.
 *
 * A cone is the one nappe its axis runs into from the apex: a point is
 * measured against the generator in its own meridian half-plane.
 * @internal
 */
import { type V3 } from './stlMath';
/** @internal */
export type FitSurface = {
    type: 'plane';
    origin: V3;
    normal: V3;
} | {
    type: 'sphere';
    center: V3;
    radius: number;
} | {
    type: 'cylinder';
    origin: V3;
    axis: V3;
    radius: number;
}
/** `axis` runs from the apex into the nappe; `semiAngle` in (0, π/2). */
 | {
    type: 'cone';
    apex: V3;
    axis: V3;
    semiAngle: number;
} | {
    type: 'torus';
    center: V3;
    axis: V3;
    major: number;
    minor: number;
};
/** @internal */
export type FitSurfaceType = FitSurface['type'];
/**

 * The distance of `p` from `s`, signed by the side `s`'s normal points to.

 * @internal

 */
export declare function signedDistance(s: FitSurface, p: V3): number;
/**

 * The unit normal of `s` at (or nearest to) `p`.

 * @internal

 */
export declare function surfaceNormal(s: FitSurface, p: V3): V3;
/**

 * Whether `a` and `b` are the same surface to within `tol` at the size `size` (used to join regions).

 * @internal

 */
export declare function sameSurface(a: FitSurface, b: FitSurface, tol: number, size: number): boolean;
