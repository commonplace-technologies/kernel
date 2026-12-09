/**
 * Unified cutter abstraction for trimming / splitting existing mesh
 * edges with a parametric curve.
 *
 * A `Cutter` is a parametric curve in 3-space (line segment or circular
 * arc) that the kernel can intersect with every edge in the mesh,
 * splitting any edges it crosses and reporting the resulting vertices.
 * The same abstraction underlies both the line tool's segment cutter and
 * the arc tool's arc cutter; tools should usually call the high-level
 * {@link HalfEdgeMesh.splitEdgesByCutter} method which dispatches to
 * the appropriate intersection routine for each edge type.
 *
 * Coordinate system: Z-up world-space, unitless.
 */
import type { Vector3 } from '../math/linear';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import type { Vertex } from './HalfEdgeMesh';
import { toleranceContext } from '../ToleranceContext';
import { CUTTER_DEFAULT_TOLERANCE } from '../math/tolerances/halfEdge';

/**
 * A line-segment cutter described by its two world-space endpoints.
 * @internal
 */
export interface LineCutter {
    type: 'line';
    start: Vector3;
    end: Vector3;
}

/**
 * An arc cutter described by an {@link ArcCurve}. The cutter's
 * geometric endpoints are `pointOnArc(arc, 0)` and `pointOnArc(arc, 1)`.
 * @internal
 */
export interface ArcCutter {
    type: 'arc';
    arc: ArcCurve;
}

/**
 * Discriminated union of all cutter shapes the kernel knows how to
 * intersect against existing mesh edges.
 * @internal
 */
export type Cutter = LineCutter | ArcCutter;

/**
 * ADR-108 K7 — any edge curve as a cutter (a Bézier of any kind): its
 * parameter is the curve's own `t` (0 at `controls[0]`), and `start` /
 * `end` are its two end points. Crossings are K1's (`intersectCurves`).
 * Taken by {@link HalfEdgeMesh.splitEdgesByCutter} only.
 * @internal
 */
export interface CurveCutter {
    type: 'curve';
    curve: EdgeCurve;
    start: Vector3;
    end: Vector3;
}

/**
 * One intersection between a cutter and a mesh edge.
 *
 * The kernel returns these in order of increasing parameter along the
 * cutter, so a caller can chain through them when constructing the
 * cutter's own edge(s) — e.g. a line that crosses three edges yields
 * three intersection records, between which the line tool builds four
 * straight sub-edges.
 * @internal
 */
export interface CutterIntersection {
    /**
     * The mesh vertex where the cutter meets the edge — either a
     * pre-existing vertex (when the intersection landed on one within
     * tolerance) or a freshly-created one materialized via
     * {@link HalfEdgeMesh.splitEdge}.
     */
    vertex: Vertex;
    /**
     * Parameter along the cutter, in [0, 1], at the intersection.
     * For line cutters this is the standard segment parameter; for arc
     * cutters this is the arc's intrinsic parameter (0 at startAngle,
     * 1 at startAngle + sweepAngle).
     */
    tCutter: number;
    /**
     * True if {@link vertex} existed before this cut and was reused;
     * false if it was created by splitting an edge at the hit point.
     */
    preExisting: boolean;
}

/**
 * Default world-space tolerance used by {@link HalfEdgeMesh.splitEdgesByCutter}
 * for snapping intersections to existing vertices and for computing
 * line-line / line-arc / arc-arc intersection numerics.
 *
 * NOTE: This is a single tunable knob today. For interactive tools, the
 * caller should project the screen-space pick aperture (in pixels) into
 * world-space at the cursor's depth and pass that via the `tol` option
 * — see the planned configurable snapping heuristics for the
 * eventual home of this conversion.
 * @internal
 */
export const DEFAULT_CUTTER_TOLERANCE = CUTTER_DEFAULT_TOLERANCE;

/**
 * The active vertex-weld / coincidence tolerance for cutting & splitting.
 *
 * ADR-083 Phase 1 (decision B, 2026-07-24): the cutter weld is a
 * **user-facing model-unit coincidence** tolerance (ADR-041's boundary —
 * `1e-4` at meter scale is 0.1 mm of *authoring* precision, ~8 orders above
 * float noise), not a kernel-internal float-regime constant. It derives from
 * the runtime-tunable {@link toleranceContext}.linear, so a watch modeler and
 * a site planner can each set an appropriate band per session. (This realizes the
 * long-documented intent above that the cutter tolerance should be
 * config-driven, not a single hardcoded knob.)
 *
 * The host's tolerance auto-scale sets `toleranceContext.linear` from the active
 * context's extent, so the watch/stadium fix (ADR-083 #1) needs no manual
 * tuning. Until something has set it (an empty context, a test, a tool run
 * outside the React tree), the weld is the legacy 1e-4, not the
 * 1e-6 default (decision 2026-10-17), unless an operation states its
 * operand (decision 2026-11-11, operand first): a draw scoped with
 * `toleranceContext.withOperand` welds at `LINEAR_REL` × its own extent,
 * so a centimeter part's first sketch in meters is not welded at 0.1 mm.
 * @internal
 */
export function activeWeldTolerance(): number {
    if (toleranceContext.linearSet) return toleranceContext.linear;
    return toleranceContext.operandLinear ?? DEFAULT_CUTTER_TOLERANCE;
}
