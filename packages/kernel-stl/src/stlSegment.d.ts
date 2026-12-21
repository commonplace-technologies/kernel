/**
 * Splitting an STL mesh into regions, each lying on one fitted surface.
 *
 * 1. **Flat groups.** Triangles are grown into flat groups by region
 *   growing from the largest triangle not yet in one: a neighbor joins when
 *   its corners lie within the tolerance of the group's plane, which is
 *   fitted again by principal component analysis as the group grows. A
 *   curved face's tessellation falls apart into groups of one or two
 *   triangles (a quad of a cylinder's strip); a flat face is one group.
 * 2. **Curved regions.** Each group that meets another across a gentle
 *   bend (a smooth edge: the normals within 30°) seeds a region for the
 *   sphere, the cylinder, the cone and the torus in turn: the surface is
 *   fitted to the seed (the group and its smooth neighbors), then grown
 *   over smooth neighbors, a group joining when all its corners lie on the
 *   surface within the tolerance and its triangles face the way the
 *   surface does there, fitted again when needed. The kind that claims
 *   the most triangles wins; one of fewer than three groups is not taken
 *   (two flat strips meeting at an angle fit a cylinder as well as a
 *   fillet does).
 * 3. Every group left over is a flat region. One of one or two triangles
 *   that meets another leftover group across a smooth edge is counted as a
 *   facet of a surface no kind fitted. Flat regions that touch and lie in
 *   one plane become one. One of slivers lying on a curved neighbor (an
 *   ear cut off a rim) goes to that neighbor, and so does any smaller
 *   region every triangle of which lies on a larger curved neighbor and
 *   faces its way (a coarse fan of chords where a rim meets a box's edge).
 *
 * A vertex standing on a chord between two others (a T-junction closed by
 * splitting the coarser face's triangle) counts as on a surface where the
 * chord's ends are: the fit reads a face, not how its neighbor was sampled,
 * so one solid tessellated two ways segments the same way.
 * @internal
 */
import { type StlMesh } from './stlMesh';
import { type FitSurface } from './stlSurface';
/**

 * One region: its triangles and the surface they lie on.

 * @internal

 */
export interface StlRegion {
    tris: number[];
    surface: FitSurface;
    /** +1 when the mesh's triangles face the way the surface's normal points, −1 when they face against it. */
    sense: 1 | -1;
    /** A flat region in a smooth patch no surface kind fitted. */
    facet: boolean;
}
/** @internal */
export interface StlSegmentation {
    regions: StlRegion[];
    /** Region of each triangle. */
    regionOf: Int32Array;
    /** The flat group of each triangle and each group's plane: what a curved region falls back to. */
    flat: {
        of: Int32Array;
        plane: FitSurface[];
    };
}
/** @internal */
export declare function segmentStl(m: StlMesh, tol: number, size: number): StlSegmentation;
/**
 * Put a curved region back as the flat groups it was grown from (facets),
 * in place: the region keeps its index for its first group and the others
 * are added. Returns the indices of the facets.
 * @internal
 */
export declare function demoteRegion(seg: StlSegmentation, r: number): number[];
