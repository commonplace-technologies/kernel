/**
 * The B-rep of a segmented STL mesh: each region a face on its fitted
 * surface, each run of mesh edges between the same two regions an edge,
 * each mesh vertex where three or more regions (or an open boundary) meet
 * a vertex.
 *
 * - **Vertices** are moved onto every surface they lie on by the
 *   Gauss–Newton method (the minimum-norm step, damped, for two surfaces
 *   or three that meet at a tangent); a vertex that does not reach them all
 *   within the tolerance stops the shell. Where surfaces meet at a tangent
 *   their crossing can lie far along the contact from the file's corner,
 *   so a corner the crossing would take farther than the tolerance stays
 *   at the point nearest it within half the tolerance of every surface,
 *   found by an active-set method that solves each linearized step's
 *   quadratic program exactly.
 * - **Edges** are the curves the two surfaces meet in. The chain's points
 *   are moved onto both surfaces the same way, with the midpoint of each
 *   mesh edge, and the curve is recognized from them: a line when they are
 *   collinear, a circle or an ellipse when they lie in one plane and on
 *   one (Kåsa's circle fit; for the ellipse the conic through them, the
 *   least eigenvector of the conic's design matrix), and otherwise a cubic
 *   B-spline through them, each span a Hermite cubic whose tangents are
 *   the curve's own (the cross product of the two normals), split until
 *   every span's middle lies within the tolerance of the curve. Where the
 *   two surfaces meet at a tangent and cross far along the contact from
 *   the file's edge, its points stay by the file's (as a corner does) and
 *   the midpoints that slid are left out, when the edge they give is a
 *   line, a circle, or a spline split at points held the same way, that
 *   lies on both surfaces; otherwise it runs on the crossing.
 * @internal
 */
import { type StlMesh } from './stlMesh';
import { type StlSegmentation } from './stlSegment';
import { type V3 } from './stlMath';
import { type FitSurface } from './stlSurface';
/** @internal */
export type BrepCurve = {
    type: 'line';
} | {
    type: 'circle';
    center: V3;
    normal: V3;
    x: V3;
    radius: number;
} | {
    type: 'ellipse';
    center: V3;
    normal: V3;
    x: V3;
    major: number;
    minor: number;
}
/** A cubic B-spline in Bézier form: `3k + 1` control points, a knot at every third. */
 | {
    type: 'bspline';
    controls: V3[];
    knots: number[];
};
/** @internal */
export interface BrepEdge {
    from: number;
    to: number;
    curve: BrepCurve;
}
/** @internal */
export interface BrepFace {
    region: number;
    surface: FitSurface;
    sense: 1 | -1;
    /** Each loop: edges and whether it runs them from `from` to `to`. */
    loops: {
        edge: number;
        forward: boolean;
    }[][];
}
/** @internal */
export interface BrepShell {
    closed: boolean;
    faces: BrepFace[];
}
/** @internal */
export interface StlBrep {
    vertices: V3[];
    edges: BrepEdge[];
    shells: BrepShell[];
    /** The farthest a mesh vertex of a shell was moved onto its surfaces. */
    moved: number;
}
/**
 * Build the B-rep of the mesh's components. A component whose vertices or
 * edges cannot be put on its surfaces is left out of `shells` and named in
 * `refused`.
 * @internal
 */
export declare function buildStlBrep(m: StlMesh, seg: StlSegmentation, tol: number): StlBrep & {
    refused: Map<number, string>;
    shellComponent: number[];
    shellMoved: number[];
};
/**
 * Where a corner the file has at `p0` goes on its surfaces: where they meet
 * (by {@link ontoAll}, anchored), or, when that is farther than `tol` from
 * `p0` (two of them meet at a tangent, and their crossing runs along the
 * contact, or three planes meet at a shallow angle), the point nearest
 * `p0` within half the tolerance of every surface, when it is nearer.
 * Null when the corner reaches none of them within `tol`.
 * @internal
 */
export declare function placeCorner(surfs: readonly FitSurface[], p0: V3, tol: number): V3 | null;
