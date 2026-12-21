import { type V3 } from '../stlMath';
/** @internal */
export type Developable = {
    kind: 'plane';
    normal: V3;
    d: number;
} | {
    kind: 'cylinder';
    axis: V3;
    center: V3;
    radius: number;
} | {
    kind: 'cone';
    axis: V3;
    apex: V3;
    halfAngle: number;
};
/** @internal */
export interface Fit {
    surface: Developable;
    gap: number;
}
/**
 * A patch to fit: points (its vertices) and its triangles' normals, centroids and areas.
 * @internal
 */
export interface Patch {
    points: V3[];
    normals: V3[];
    centroids: V3[];
    areas: number[];
}
/**
 * p projected onto the surface (its nearest point, for points near it).
 * @internal
 */
export declare function projectTo(s: Developable, p: V3): V3;
/**
 * Distance from p to a developable.
 * @internal
 */
export declare function distanceTo(s: Developable, p: V3): number;
/**
 * The unit normal of a developable at (near) p: the gradient of its distance.
 * @internal
 */
export declare function normalAt(s: Developable, p: V3): V3;
/**
 * Whether a patch's triangles face one way across the surface: the share
 * of area whose normal is not within about 78° of the surface's, on the
 * side most of the patch faces. A patch that folds back on itself (two
 * sides of a thin wall, a spout's near and far side) fits within the gap
 * but cannot lie flat as one piece.
 * @internal
 */
export declare function misfacing(s: Developable, pt: Patch): number;
/**
 * `s` refit by the minimax fit to hold every point, when that brings its
 * largest distance down; else `s` as it was.
 * @internal
 */
export declare function tighten(s: Developable, points: V3[]): Fit;
/** @internal */
export declare function fitDevelopable(pt: Patch, target?: number, refine?: boolean, kinds?: readonly Developable['kind'][]): Fit;
