/**
 * The shapes hidden-line removal shares with its callers: the visibility
 * tester the pass builds (`HiddenLine.ts`) and the pieces it answers.
 * Nothing here does geometry.
 */
import type { Matrix4, Vector3 } from '../../math/linear';
import type { ArcCurve, EllipseCurve } from '../../half-edge/EdgeCurve';
import type { CutConvention } from './CutConventions';
import type { ProjectableMeshItem, ProjectedEntity } from './ProjectedEntities';
import type { ProjectionPlaneFrame } from './ProjectionPlaneFrame';

/**
 * One piece of a split `solid` run: visible, or covered by something in
 * front of it. Points are world, depths are the frame depths along them.
 * @internal
 */
export interface VisibilityPiece {
    occluded: boolean;
    points: Vector3[];
    depths: number[];
}

/**
 * A curved face's silhouette seen from the camera, world
 * points on the true surface: an exact straight line (two points) on a
 * developable face, a polyline of exact points otherwise.
 * @internal
 */
export interface Silhouette {
    /** The face the silhouette lies on. */
    faceId: string;
    points: Vector3[];
    exact: boolean;
    /** A traced curve's point between two of its points, at chord parameter t (see {@link CurveBetween}). */
    between?: CurveBetween;
}

/**
 * The point of a traced curve between two consecutive points of it, at
 * chord parameter `t` — ON the curve, where the chord is not. The pass
 * decides a traced silhouette's visibility on the curve itself: its
 * chords run inside a convex surface by their sagitta, where the
 * surface itself would hide them. Null where it cannot place the point
 * (points it does not know; a degenerate neighborhood such as a pole).
 * @internal
 */
export type CurveBetween = (a: Vector3, b: Vector3, t: number) => Vector3 | null;

/**
 * Answers visibility questions against one camera's occluders. Built once per
 * projection, consulted per `solid` run.
 * @internal
 */
export interface VisibilityTester {
    /**
     * Split a polyline into visible and occluded pieces, exact at the
     * breaks. When the polyline tessellates an arc (`arc`: the edge's
     * curve in mesh space and the mesh's world matrix), a break inside a
     * chord is moved onto the true arc, so the export can emit exact
     * sub-arcs.
     */
    split(
        points: readonly Vector3[],
        depths: readonly number[],
        arc?: { curve: ArcCurve | EllipseCurve; matrix: Matrix4 },
        between?: CurveBetween,
    ): VisibilityPiece[];
    /** Whether a single world point at `depth` is covered. */
    pointOccluded(point: Vector3, depth: number): boolean;
    /** The silhouettes of an item's curved faces. */
    silhouettes(item: ProjectableMeshItem): Silhouette[];
    /**
     * What the tester could not check exactly: items it could not
     * triangulate, which hide nothing, and curved faces whose true surface
     * it could not evaluate, whose triangles decide instead (within their
     * chord deviation of the surface), or whose evaluator failed while
     * answering (it then covers nothing there, and traces no silhouette).
     * A face is listed once; read the list after the last question, since
     * a failure while answering adds to it. Empty when every answer is
     * exact.
     */
    readonly unchecked: VisibilityUnchecked;
}

/**
 * The parts of a camera's occluders a tester answered without its exact
 * test (see {@link VisibilityTester.unchecked}). `items` index the items
 * the tester was built from.
 * @internal
 */
export interface VisibilityUnchecked {
    items: number[];
    faces: { item: number; faceId: string }[];
}

/**
 * Builds a camera's tester from the kept geometry and its section's cut
 * fills (the caps). `scope` is a section's instance chain: items
 * outside it are uncut.
 * @internal
 */
export type VisibilityTesterFactory = (
    items: readonly ProjectableMeshItem[],
    frame: ProjectionPlaneFrame,
    cut: CutConvention,
    scope: readonly string[],
    caps: readonly ProjectedEntity[],
) => VisibilityTester;
