/**
 * Named tolerances of `packages/kernel/src/core` outside `scene/`, `half-edge/`, `io/` and
 * `math/` (verbs, arrangement, render, controller, bsp, analysis and the
 * rest; plan 041 P1–P2): each value is the literal
 * it replaced, to the bit. A value that is a basis quantum in meaning and
 * value is not repeated here; its call site reads the quantum from
 * `./basis`.
 * A value stated as `decades(q, k)` sits a whole number of decades from the
 * basis quantum `q`, to the bit of the literal it replaced, which its line
 * keeps as a trailing comment (`REFERENCE_SIZE` marks one in model units);
 * the decade is today's calibration, and moving it is P3. A value still
 * written as a literal is counted by the ratchet
 * (`eslint-rules/tolerance-literals.json`, `homes`), and its JSDoc says why
 * it is not on the basis.
 * A value whose JSDoc says "was …" has since been moved onto the basis
 * (plan 041 P3) and names the literal it replaced.
 * @module
 */

import { TOLERANCES } from '../KernelTolerances';
import { ANGULAR_RESOLUTION, ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL, CENTRAL_DIFFERENCE_STEP, FLOAT32_EPSILON, FLOAT64_EPSILON, PARAM_RESOLUTION, REFERENCE_SIZE, RESOLUTION_REL, UNIT_ZERO, decades } from './basis';
import { RENDER_DEVIATION_REL } from './halfEdge';

// ─── Table entries named once ──────────────────────────────────────

/**
 * A curve parameter this close to 0 or 1 is the curve's end
 * (`TOLERANCES.curveSplitParamInset`). Dimensionless (parameter).
 * ArrangementFaceSync (`drawnCurve2D`). Basis: the table entry.
 * @internal
 */
export const CURVE_END_PARAM = TOLERANCES.curveSplitParamInset;

// ─── Rounding-level zeros and division floors ──────────────────────

/**
 * The floor under a screen-space derivative (`fwidth`) that an analysis
 * shader divides by to antialias a stripe or band edge: below it the
 * value is flat across the pixel and the edge is drawn hard.
 * Dimensionless (per device pixel). Surface reflection (the host's stripe shader, the
 * environment map's ring lights). Not on the basis: a pixel-scale floor, not a geometric band.
 * @internal
 */
export const SHADER_DERIVATIVE_FLOOR = 1e-4;

/**
 * The floor under what the hatching shader divides by: a model
 * coordinate's change across a pixel, and a face's albedo. Only keeps a
 * degenerate pixel (a face seen exactly edge-on, a black face) from
 * dividing by zero. Hatching (the host's ruled hatch, the face tone).
 * @internal
 */
export const HATCH_SHADER_FLOOR = FLOAT32_EPSILON;

/**
 * A Newton step on a 2D curve's parameter smaller than this has converged.
 * Dimensionless (parameter). Curve2D (`projectToCurve`). Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const CURVE_PROJECT_PARAM_STALL = 4 * FLOAT64_EPSILON;

/**
 * A ray whose direction's dot with a section plane's normal is below this
 * is parallel to the plane. Dimensionless. Section clip (kept ray interval).
 * Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const SECTION_RAY_PARALLEL = 4 * FLOAT64_EPSILON;

/**
 * Two kept intervals of a ray closer than this share of where they meet
 * are one interval (a ray through a jog's corner leaves one run's slab by
 * one plane and enters the next by another); relative to the meeting
 * point's magnitude, `|ray origin| + |t|`. Section clip
 * (kept ray intervals). Basis: {@link RESOLUTION_REL}: the planes are
 * exact (plan 041 P3, absolute-length class; was 1e-12 in model units).
 * @internal
 */
export const SECTION_INTERVAL_JOIN_REL = RESOLUTION_REL;

/**
 * Stands in for a zero component of a ray's unit direction, so the grid
 * walk's reciprocal stays finite. Dimensionless. SpatialIndex (`raycast`).
 * Basis: `decades(UNIT_ZERO, 2)`.
 * @internal
 */
export const RAY_DIRECTION_ZERO_SUBSTITUTE = decades(UNIT_ZERO, 2); // 1e-10

/**
 * At or below this times `max(|eU|, |eV|)³` the planarity ratio's
 * denominator `|eU|·|eV|·max(|eU|, |eV|)` has vanished (the shorter edge
 * is under this share of the longer) and the quad is degenerate; relative
 * to the quad's longer edge, cubed. TranslationSurface
 * (validate quad planarity). Basis: {@link RESOLUTION_REL}: the corners
 * are exact, and a shorter edge leaves the ratio float noise (plan 041
 * P3, absolute-length class; was 1e-30 in cubed model units).
 * @internal
 */
export const QUAD_PLANARITY_DENOM_REL = RESOLUTION_REL;

/**
 * A unit-or-zero face normal (`computePathNormal`, `offsetFaceNormal`) or a
 * given plane normal whose squared length is below this has no direction;
 * dimensionless squared length. Construction conversion, EraseController,
 * MergeController, circleVerb, cuboidVerb (a sector's normal). Basis:
 * {@link ANGULAR_RESOLUTION_SQ}, the same value (plan 041 P3; was 1e-12,
 * filed with the absolute lengths). A raw Newell sum is an area and uses
 * ADR-083's `degenerateLoopAreaFloorSq` instead.
 * @internal
 */
export const ZERO_NORMAL_LENGTH_SQ = ANGULAR_RESOLUTION_SQ;

/**
 * Two 2D guide points whose squared distance is at most this are one point.
 * Squared length. Guides verb. Basis: `RESOLUTION_REL ** 2 * REFERENCE_SIZE ** 2`.
 * @internal
 */
export const GUIDE_POINTS_APART_SQ = RESOLUTION_REL ** 2 * REFERENCE_SIZE ** 2; // 1e-18

// ─── Analysis ──────────────────────────────────────────────────────

/**
 * Bound on the dimensionless Gaussian curvature `|K|·L²` under which a
 * surface is developable. Dimensionless. Developability
 * (`DEVELOPABILITY_KL2`). Kept as dimensionless policy (plan 041 P3, class 7 D4): the curvature-times-area bound under which Merge treats triangles as developable; scale-free by construction. Basis: `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const DEVELOPABLE_KL2_BAND = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * Tolerance of the ruling classifier's span-ratio comparisons.
 * Dimensionless. RulingClassifier (`CLASSIFY_TOL`). Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const RULING_CLASSIFY_TOL = APPROXIMATION_REL; // 1e-6

/**
 * Two rulings whose directions make `sin²θ` below this are parallel when
 * estimating an apex. Dimensionless. Unfold (`RULING_PARALLEL_SINSQ`).
 * Basis: {@link ANGULAR_RESOLUTION_SQ}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const RULING_PARALLEL_SIN_SQ = ANGULAR_RESOLUTION_SQ;

/**
 * A strip's rail, ruling or apex radius shorter than this fraction of the
 * rails' extent has collapsed. Relative to a size. Unfold
 * (`zeroLengthFloor`). 1e-3 × RESOLUTION_REL. Basis: `decades(RESOLUTION_REL, -3)`.
 * @internal
 */
export const STRIP_COLLAPSE_REL = decades(RESOLUTION_REL, -3); // 1e-12

// ─── Arrangement ───────────────────────────────────────────────────

/**
 * A summed ring direction whose in-plane part is shorter than this fraction
 * of its length (floored at 1) has no in-plane angle. Relative to a size.
 * ArrangementFaceSync (`planMixedRing`). Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const RING_DIRECTION_IN_PLANE_REL = ANGULAR_RESOLUTION;

/**
 * An off-plane pair's normal whose dot with an in-plane ring direction is at
 * most this lies in that direction's plane, and the fan is declined.
 * Dimensionless. ArrangementFaceSync (`closedFanRing`). Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const FAN_DIRECTION_IN_PLANE = ANGULAR_RESOLUTION;

/**
 * Parameter step of the finite-difference derivatives of a 2D Bezier (a
 * central first and second difference on one stencil). Dimensionless
 * (parameter). Curve2D (`derivatives`). Basis:
 * {@link CENTRAL_DIFFERENCE_STEP}, set for the first derivative (plan 041
 * P3, finite-difference class; was 1e-5).
 * @internal
 */
export const BEZIER2D_DERIVATIVE_STEP = CENTRAL_DIFFERENCE_STEP;

/**
 * How far inside its end a 2D Bezier with a degenerate end handle reads its
 * curvature. Dimensionless (parameter). Curve2D (`dartTangent`). Kept as dimensionless policy (plan 041 P3, class 7 D4): a share of the normalized parameter, far enough in to leave the degenerate end; no size enters it. Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const CURVATURE_END_INSET = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * Parameter step of a central-difference derivative on a curve or surface.
 * Dimensionless (parameter). Curve2D (arc length), CircleCurvedHost
 * (`refineOntoSurface`). Basis: {@link CENTRAL_DIFFERENCE_STEP} (plan 041
 * P3, finite-difference class; was 1e-6).
 * @internal
 */
export const PARAM_FD_STEP = CENTRAL_DIFFERENCE_STEP;

/**
 * Sampling deviation of a face loop's curved edges for containment, as a
 * fraction of the loop's extent. Relative to a size. PlanarClusters
 * (`LOOP_DEVIATION_REL`). Basis: 100 × {@link APPROXIMATION_REL}: a sampling deviation, a fit (plan 041 P3, class 7 D3; the same value, 1e-4).
 * @internal
 */
export const LOOP_SAMPLE_DEVIATION_REL = 100 * APPROXIMATION_REL;

/**
 * Chord sag of a flat pattern's curved edges, as a fraction of the
 * diagonal of the box of the part (shell) the edge is on. Relative to a size. FlatPattern
 * (`PATTERN_DEVIATION_REL`). Basis: 100 × {@link APPROXIMATION_REL}, a
 * sampling deviation like {@link LOOP_SAMPLE_DEVIATION_REL} (replaced an absolute 1 mm).
 * @internal
 */
export const FLAT_PATTERN_CHORD_REL = 100 * APPROXIMATION_REL;

/**
 * A pattern edge's run is read as a line or a circle when every point of
 * it lies within this fraction of its size of one: the runs of lines and
 * arcs are their curves' own points, moved rigidly or developed exactly.
 * Relative to a size. PageCurves. Basis: {@link RESOLUTION_REL}.
 * @internal
 */
export const PAGE_CURVE_RECOGNIZE_REL = RESOLUTION_REL;

/**
 * Largest gap a fitted page curve (a cubic Bézier spline through a run
 * with no exact plane form) may leave from the edge, as a fraction of the
 * part's box diagonal. Relative to a size. PageCurves. Basis:
 * {@link APPROXIMATION_REL}, a fit: a micron on a meter-sized part.
 * @internal
 */
export const PAGE_CURVE_FIT_REL = APPROXIMATION_REL;

/**
 * Chord sag of the dense run a page curve is fitted to and measured on,
 * as a fraction of the part's box diagonal. Relative to a size.
 * PageCurves. Basis: {@link APPROXIMATION_REL}, the fit's own
 * tolerance: the fit's stated error adds it, so a fitted curve is within
 * twice that of the edge.
 * @internal
 */
export const PAGE_CURVE_DENSE_REL = APPROXIMATION_REL;

/**
 * Largest gap a cubic Bézier may leave from the circular or elliptic arc
 * it draws in a page's PDF (PDF has no arcs). Length in millimeters on
 * the paper. PaperOutput, PageCurveDraw. Basis: 100 × {@link APPROXIMATION_REL}
 * read in millimeters, a tenth of a micron: under the 0.001 the page's
 * coordinates are written to, so the drawn arc is the arc.
 * @internal
 */
export const PAGE_ARC_CUBIC_DEVIATION_MM = 100 * APPROXIMATION_REL;

/**
 * Floor of that sampling deviation, for a loop of no extent. Length in
 * model units. PlanarClusters. Basis: `UNIT_ZERO * REFERENCE_SIZE`.
 * @internal
 */
export const LOOP_SAMPLE_DEVIATION_FLOOR = UNIT_ZERO * REFERENCE_SIZE; // 1e-12

// ─── BSP ───────────────────────────────────────────────────────────

/**
 * The fraction of the hull's area an opposing extent's fragments may leave
 * uncovered and still count as convex. Dimensionless. CoplanarResolve
 * (`HULL_CONVEX_REL_TOL`). Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const HULL_CONVEX_AREA_REL = APPROXIMATION_REL; // 1e-6

/**
 * `1 − cos` of the angle below which a fragment of the other operand is
 * parallel enough to a coplanar group to be tested as the surface a piece
 * lies on (about 1.4e-3 rad); the plane band on the piece's corners
 * decides. Dimensionless. CoplanarResolve (`strayFragments`).
 * @internal
 */
export const COPLANAR_STRAY_COS_GAP = ANGULAR_RESOLUTION;

/**
 * How far a cut vertex may sit off the surface (a chord's sagitta) and
 * still be re-fit onto it, as a fraction of the surface's scale. Relative
 * to a size. PatchSeamFit (`REACH_REL`), TrimmedPatchRefit and
 * TrimmedRailRefit (`MAX_SNAP_REL`). Basis: 5 × {@link RENDER_DEVIATION_REL} (plan 041 P3, class 7 D3; the same value, 5e-3): a cut vertex lies on a chord made at `RENDER_DEVIATION_REL` of its curve's size or at the composer's capped sampling, so the reach must be at least that sag; on `APPROXIMATION_REL` the re-fits would bail with "vertex-far-from-surface", and the faces they hand to validator rule 21 would fall back.
 * @internal
 */
export const CUT_VERTEX_SNAP_REL = 5 * RENDER_DEVIATION_REL;

/**
 * A hole outline whose inversion residual exceeds this fraction of the
 * face's diameter is off the surface. Relative to a size.
 * TessellationGateway. Basis: `decades(APPROXIMATION_REL, 3)`. The diameter was floored at 1, which made
 * the band an absolute 1e-3 below unit size, a large share of a small
 * face, so an outline well off it was accepted (plan 041 P3, class 7 D2;
 * the same at diameter 1 and up).
 * @internal
 */
export const HOLE_OUTLINE_RESIDUAL_REL = decades(APPROXIMATION_REL, 3); // 1e-3

// ─── Controllers and clipboard ─────────────────────────────────────

/**
 * How far a pasted guide frame may be from orthonormal and still be read
 * as a frame. Dimensionless. Clipboard guide paste
 * (`PASTED_FRAME_TOLERANCE`). Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const PASTED_FRAME_ORTHONORMAL = ANGULAR_RESOLUTION;

/**
 * A pick on a curved host's tessellation within this fraction of the
 * surface's scale lies on the surface. Relative to a size. CircleCurvedHost
 * (`PICK_ON_SURFACE_REL`). Basis: 10 × {@link RENDER_DEVIATION_REL} (plan 041 P3, class 7 D3; the same value, 1e-2): the pick lands on the drawn tessellation, which sags by at most `RENDER_DEVIATION_REL` of the curve's size (the viewport's cap only makes it finer), so the band holds that sag ten times over.
 * @internal
 */
export const CURVED_PICK_ON_SURFACE_REL = 10 * RENDER_DEVIATION_REL;

// ─── Render ────────────────────────────────────────────────────────

/**
 * A ratio this close to a whole number, relative to its size (floored at 1
 * in scale bar pick), is that whole number. Dimensionless.
 * Ground scale bar layout (`divides`), scale bar pick (its decimals). Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const SCALE_BAR_WHOLE_REL = APPROXIMATION_REL; // 1e-6

/**
 * Slack on the scale bar's inch-length thresholds. Length in inches.
 * Scale bar pick. Not on the basis: a slack in inches on a display rule.
 * @internal
 */
export const SCALE_BAR_INCH_SLACK = 1e-9;

/**
 * How far a drag-orbit is kept off the poles. Angle in radians.
 * Orientation gizmo layout (`POLAR_EPS`). Basis: 1000 × {@link ANGULAR_RESOLUTION}: a margin well clear of the pole's singular frame yet invisible in the orbit (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const ORBIT_POLAR_MARGIN = 1000 * ANGULAR_RESOLUTION;

// ─── Translation surfaces ──────────────────────────────────────────

/**
 * Default bound on a translation-surface quad's planarity ratio (scalar
 * triple product over `|eU|·|eV|·max(|eU|, |eV|)`). Dimensionless.
 * TranslationSurface (validate quad planarity),
 * materialize translation surface. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const QUAD_PLANARITY_RATIO = ANGULAR_RESOLUTION;

// ─── Verbs ─────────────────────────────────────────────────────────

/**
 * A displacement, radius, axis, step or segment shorter than this multiple
 * of the model's weld is zero, and the verb or tool refuses it.
 * Dimensionless: relative to `toleranceContext.linear`, read through
 * `toleranceContext.linearTimes`. arcVerb, array verb, developableVerb,
 * lineVerb, transform step, the host's rectangular array tool. Basis: the user
 * layer's `linear` (plan 041 P3, class 7 D1, decision 2026-10-21
 * "Follow tolerance"; was 1e-9 in model units, the same at the default
 * `linear` of 1e-6).
 * @internal
 */
export const VERB_ZERO_LENGTH_LINEAR = 1e-3;

/**
 * An arc chord or a raised height shorter
 * than this multiple of the model's weld is degenerate, and the verb
 * refuses it. Dimensionless: relative to `toleranceContext.linear`, read
 * through `toleranceContext.linearTimes`. arcVerb, cuboidVerb.
 * Basis: the user layer's `linear` (plan 041 P3, class 7 D1, ruling
 * 2026-10-21 "Follow tolerance"; was 1e-6 in model units, the same at the
 * default `linear` of 1e-6).
 * @internal
 */
export const VERB_MIN_EXTENT_LINEAR = 1;

/**
 * A circle radius or ellipse semi-axis shorter than this multiple of the
 * circle's own weld (the model's weld is only a ceiling) is refused by the Circle tool and `tool.circle` /
 * `tool.ellipse`. Dimensionless: relative to `toleranceContext.linear`,
 * read through `toleranceContext.linearTimes` (`circleMinRadius()` in
 * circleVerb). Basis: the user layer's `linear` (plan 041 P3, class 7 D1,
 * decision 2026-10-21 "Follow tolerance"; was 0.001 in model units, the
 * same at the default `linear` of 1e-6, so a drawing at unit size refuses
 * what it did and a centimeter part in meters can draw sub-millimeter holes).
 * @internal
 */
export const CIRCLE_MIN_RADIUS_LINEAR = 1e3;

/**
 * Three points whose edge vectors' cross product, squared, is below this
 * share of the product of their squared lengths (a squared sine) are
 * collinear; dimensionless. arcVerb (`COLLINEAR_SIN_SQ`). Basis:
 * {@link ANGULAR_RESOLUTION_SQ} (plan 041 P3, absolute-length class; was
 * 1e-9 on the squared cross product, a fourth power of a length).
 * @internal
 */
export const ARC_COLLINEAR_SIN_SQ = ANGULAR_RESOLUTION_SQ;

/**
 * An arc sweep or rotation angle smaller than this is zero, and the verb
 * refuses it. Angle in radians. arcVerb, the transform step. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const VERB_ZERO_ANGLE = ANGULAR_RESOLUTION;

/**
 * A scale factor this close to 1 changes nothing, and Scale refuses it.
 * Dimensionless. Transform step. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const SCALE_FACTOR_IDENTITY = APPROXIMATION_REL; // 1e-6

/**
 * Two unit directions whose cross product's length (`|sin θ|`) is below
 * this are one direction. Dimensionless. Array verb (`PARALLEL_SIN`),
 * circleVerb. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const VERB_PARALLEL_SIN = ANGULAR_RESOLUTION;

/**
 * Relative band within which a verb's operands count as coplanar, square or
 * nonzero, as a fraction of their size (floored at 1 at most sites).
 * Relative to a size. circleVerb, cuboidVerb, rectangleVerb (`REL_TOL`).
 * Basis: `APPROXIMATION_REL`, by value: it validates input rather than
 * bounding a fit.
 * @internal
 */
export const VERB_OPERAND_REL = APPROXIMATION_REL; // 1e-6

// ─── hosted flip planes ──────────────────────────────────────────────

/**
 * An opening's in-plane axis with a squared length under this, once its
 * inward part is removed, is no axis, and one square to the inward
 * direction is taken. Dimensionless squared length: the axis is a unit
 * direction (`transformDirection`) less its part along the unit inward,
 * a sine, not the opening's size. Hosted flip planes. Basis:
 * `decades(ANGULAR_RESOLUTION_SQ, -6)`; {@link ANGULAR_RESOLUTION_SQ} itself
 * would be 10⁶ looser.
 * @internal
 */
export const OPENING_AXIS_ZERO_SQ = decades(ANGULAR_RESOLUTION_SQ, -6); // 1e-18

/**
 * How far behind an opening's center, as a fraction of the parts' reach,
 * the wall probe starts. Relative to a size. Hosted flip planes. Basis: `decades(APPROXIMATION_REL, 3)`.
 * The reach was floored at 1, which made the back-off an absolute 1e-3
 * below unit size, so on a small host the probe started behind a part
 * standing in front of the wall and read it as the wall (plan 041 P3,
 * class 7 D2; the same at reach 1 and up).
 * @internal
 */
export const WALL_PROBE_BACKOFF_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * Two wall spans closer than this fraction of the parts' reach are one
 * wall. Relative to a size. Hosted flip planes. 1e3 × RESOLUTION_REL; the
 * value is APPROXIMATION_REL.
 * @internal
 */
export const WALL_SPAN_TOUCH_REL = APPROXIMATION_REL;

/**
 * How far into a plane's cell `arrangement/CrossSection.ts` probes an edge's
 * projected direction from a corner, as a fraction of the cell's shortest
 * side: near enough to the corner that no other part of its outline is
 * reached. A fraction of the cell, not a model length, so it scales with it.
 * @internal
 */
export const CROSS_SECTION_PROBE_FRACTION = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * The most a solid may stand out of another and still be read as within
 * it when both Boolean engines have failed on the pair
 * (`bsp/ContainedOperand.ts`), as a fraction of the outer solid's box
 * diagonal: the cap on the BSP engine's own chord sag of the outer
 * solid's curved walls, beyond which a pair that only nearly nests is
 * left refused. Dimensionless. Basis: three decades over the
 * approximation quantum, a chord a few degrees of a wall's turn.
 * @internal
 */
export const CONTAINED_OPERAND_BAND_REL = decades(APPROXIMATION_REL, 3); // 1e-3
