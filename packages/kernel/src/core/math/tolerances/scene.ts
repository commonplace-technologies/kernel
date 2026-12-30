/**
 * Named tolerances of `packages/kernel/src/core/scene/` (plan 041,
 * P1–P2): each value below replaced, to the bit, a literal at the call
 * sites it names. A site whose value and meaning match a basis quantum
 * (`./basis`) or a `TOLERANCES` entry imports that instead.
 *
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
import { ANGULAR_RESOLUTION, ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL, FLOAT64_EPSILON, PARAM_RESOLUTION, REFERENCE_SIZE, RESOLUTION_REL, UNIT_ZERO, decades } from './basis';
import { RENDER_DEVIATION_REL } from './halfEdge';

// ─── Aliases of TOLERANCES entries ──────────────────────────────────

/**
 * Relative gap within which an in-plane map counts as a similarity, and a
 * carried sample lies on the carried mark; dimensionless / relative to a
 * size; host code. Basis: `TOLERANCES.carrySimilarityRel`.
 * @internal
 */
export const CARRY_SIMILARITY_REL = TOLERANCES.carrySimilarityRel;

/**
 * `|sweep| ≥ 2π − this` is a whole ellipse, and a sweep past `2π + this`
 * is invalid; angle in radians; host code. Basis: `TOLERANCES.ellipseFullSweep`.
 * @internal
 */
export const ELLIPSE_FULL_SWEEP = TOLERANCES.ellipseFullSweep;

/**
 * A promoted region's depth at or below this is degenerate, matching the
 * prism build's reject; length in model units; host code.
 * Basis: `TOLERANCES.minExtrudeDistance`.
 * @internal
 */
export const MIN_EXTRUDE_DISTANCE = TOLERANCES.minExtrudeDistance;

// ─── Rounding ───────────────────────────────────────────────────────

/**
 * Two points closer than this times the size differ only by rounding;
 * relative to a size; host code. Basis: 4096 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-12).
 * @internal
 */
export const COINCIDENT_ROUNDING_REL = 4096 * FLOAT64_EPSILON;

/**
 * Sines and cosines under this are zero, so 90° and 180° turns land
 * exactly; dimensionless; host code. Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const TRIG_ROUND_ZERO = 4 * FLOAT64_EPSILON;

/**
 * A Newton step on an ellipse's angle under this has converged; angle in
 * radians; host code. Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const NEWTON_ANGLE_STEP_FLOOR = 4 * FLOAT64_EPSILON;

/**
 * A segment's depth span under this is zero, and the segment is tested by
 * one end; length in model units; host code. Basis: `decades(UNIT_ZERO, -3) * REFERENCE_SIZE`.
 * @internal
 */
export const DEPTH_SPAN_FLOOR = decades(UNIT_ZERO, -3) * REFERENCE_SIZE; // 1e-15

/**
 * Depth band of a hidden-line occlusion test against a parametric face's
 * facets; relative to a size (the face's extent); host code.
 * Basis: 512 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-13).
 * @internal
 */
export const HIDDEN_DEPTH_ROUNDING_REL = 512 * FLOAT64_EPSILON;

/**
 * Convergence of the section's area quadrature: two refinements agreeing
 * to this fraction are done; relative to a size (an area);
 * Host code. Basis: 32 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-14).
 * @internal
 */
export const SECTION_QUADRATURE_REL = 32 * FLOAT64_EPSILON;

// ─── Lengths and directions ─────────────────────────────────────────

/**
 * Shorter than this, two points make no line, an arc has no radius, and a
 * mark's consecutive points are one; relative to the points' own
 * magnitude; host code (a Dividers aim on its center among them).
 * Basis: {@link RESOLUTION_REL}: the points are exact (plan 041 P3,
 * absolute-length class; was 1e-9 in model units, and 1e-9 for the
 * Dividers aim, as `GIVEN_VECTOR_ZERO_SQ` = 1e-18 squared).
 * @internal
 */
export const DEGENERATE_LENGTH_REL = RESOLUTION_REL;

/**
 * A unit direction with its part along another unit direction removed (a
 * sine, so an order-one vector) with a squared length under this is too
 * short to normalize; dimensionless squared length: a view forward, a
 * camera up, a glue axis or a glue normal made square to another,
 * `Z × normal` for a section's default across; host code.
 * Basis: {@link ANGULAR_RESOLUTION_SQ}, the same value (plan 041 P3,
 * dimensionless class; was 1e-12, filed with the absolute lengths).
 * @internal
 */
export const DIRECTION_LENGTH_SQ_FLOOR = ANGULAR_RESOLUTION_SQ;

/**
 * A section's given normal or across direction with a squared length at
 * or under this is zero; a direction the caller supplies at any
 * magnitude, so dimensionless, not a length; host code. Basis:
 * `decades(ANGULAR_RESOLUTION_SQ, -6)` ({@link ANGULAR_RESOLUTION_SQ} itself
 * would refuse what is accepted now).
 * @internal
 */
export const GIVEN_VECTOR_ZERO_SQ = decades(ANGULAR_RESOLUTION_SQ, -6); // 1e-18

/**
 * A sine or cosine between unit vectors within this of zero (or of one)
 * makes them parallel or perpendicular: an axis on a world axis, a
 * section edge-on, a world-up too steep to steer by; dimensionless;
 * `InstanceTransform.ts` and host code. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const UNIT_DOT_BAND = ANGULAR_RESOLUTION;

/**
 * Relative deviation of a linear map from a pure scale: unequal column
 * lengths, or an axis's image off the axis; relative to a size (the
 * scale factor); `InstanceTransform.ts`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const LINEAR_MAP_REL = APPROXIMATION_REL; // 1e-6

/**
 * A placement whose unit columns span a volume under this is singular;
 * dimensionless; host code. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const INSTANCE_MIN_UNIT_DET = ANGULAR_RESOLUTION;

/**
 * Two roll angles closer than this are the same roll, and a roll this
 * close to zero is zero; angle in degrees (dimensionless);
 * Host code. Basis: {@link PARAM_RESOLUTION}: two computed values of one roll angle (plan 041 P3, dimensionless class; the same value).
 * @internal
 */
export const DEGREE_TIE = PARAM_RESOLUTION;

// ─── Arrays ─────────────────────────────────────────────────────────

/**
 * Chord deviation an array path's curved edge is tessellated to; relative
 * to a size (the edge's chord); host code. Basis: 100 ×
 * {@link APPROXIMATION_REL}, the same value: a path the copies are spaced
 * along, a coarser fit than a measured length. The chord was floored at 1,
 * which made the deviation an absolute 1e-4 below unit size (5% of a 2e-3
 * chord), so copies sat off a small curve (plan 041 P3, class 7 D2; the
 * same at chord 1 and up).
 * @internal
 */
export const ARRAY_PATH_CHORD_REL = 100 * APPROXIMATION_REL;

/**
 * Band within which a re-read array path's length matches the stored
 * one; relative to a size (the path's length, at least 1);
 * Host code. Basis: {@link APPROXIMATION_REL}, the same value: a re-read path length is a measured length, held to the approximation band (plan 041 P3, relative-band class).
 * @internal
 */
export const ARRAY_PATH_MATCH_REL = APPROXIMATION_REL;

/**
 * Weight of a candidate step's turn against its travel when an array's
 * step is recognized; relative to a size (length per radian of turn, as a
 * share of the selection's largest coordinate); host code.
 * Basis: `decades(APPROXIMATION_REL, 3)`. The scale was floored at 1, so below unit size a turn weighed
 * up to 1000× more against travel and a set could be read with its axes
 * in another order (plan 041 P3, class 7 D2; the same when a coordinate
 * reaches 1).
 * @internal
 */
export const ARRAY_STEP_TURN_WEIGHT = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * Relative band within which a motion's linear part counts as a
 * similarity, and a turn about a line as rigid; dimensionless;
 * Host code. Basis: `decades(APPROXIMATION_REL, -1)`.
 * @internal
 */
export const ARRAY_SIMILARITY_REL = decades(APPROXIMATION_REL, -1); // 1e-7

/**
 * Relative band within which an array's translation counts as along an
 * axis; dimensionless; host code. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const ARRAY_ALONG_AXIS_REL = APPROXIMATION_REL; // 1e-6

// ─── Cameras and views ──────────────────────────────────────────────

/**
 * Tilt given to a preset view direction parallel to the camera's up;
 * angle in radians; host code. Basis: 1000 × {@link ANGULAR_RESOLUTION}: a tilt well clear of the camera's parallel-up test yet invisible in the view (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const PLAN_VIEW_TILT = 1000 * ANGULAR_RESOLUTION;

/**
 * The least sine between an aim and its axis that still re-orthogonalizes
 * the Context frame; dimensionless; host code. Basis: 1000 × {@link ANGULAR_RESOLUTION}: a conditioning gate; below it the re-orthogonalized axis is unstable (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const CONTEXT_AIM_MIN_SINE = 1000 * ANGULAR_RESOLUTION;

/**
 * A regenerated cuboid's corner within this fraction of the cuboid's
 * largest side of its box face is on it; relative to a size;
 * Host code. Basis: {@link APPROXIMATION_REL}: the corners
 * may carry a compose round-trip's noise, float32 when the composer falls
 * back (plan 041 P3, absolute-length class; was 1e-6 in model units).
 * @internal
 */
export const CUBOID_CORNER_REL = APPROXIMATION_REL;

/**
 * A round room's width and depth (and its wall thickness across them)
 * agree within this fraction of the larger size; a ratio;
 * Host code. Basis: {@link RESOLUTION_REL}, the same value: two sizes that agree to resolution are one size (plan 041 P3, relative-band class).
 * @internal
 */
export const ROUND_ROOM_SQUARE_REL = RESOLUTION_REL;

/**
 * Depth band for "on the cut plane, or on a band boundary", shared by the
 * cut classifier, the section point tests and the projected edge
 * splitter; relative to the cut's model size (the projection's largest
 * world coordinate; 1 where a caller has no size);
 * Host code.
 * Basis: {@link RESOLUTION_REL}, the same value: the depths are computed
 * from world points whose float noise scales with their magnitude
 * (plan 041 P3, absolute-length class; was 1e-9 in model units).
 * @internal
 */
export const CUT_DEPTH_REL = RESOLUTION_REL;

// ─── Hidden line ────────────────────────────────────────────────────

/**
 * Least cell width of the hidden-line triangle grid, so the grid's
 * divisions stay finite; length in model units; host code.
 * Basis: `UNIT_ZERO * REFERENCE_SIZE`.
 * @internal
 */
export const GRID_CELL_FLOOR = UNIT_ZERO * REFERENCE_SIZE; // 1e-12

/**
 * A facing value (`N̂ · n`) under this at both ends of a step is
 * difference noise; dimensionless; host code. Basis: `decades(ANGULAR_RESOLUTION, -1)`.
 * @internal
 */
export const SILHOUETTE_FACING_NOISE = decades(ANGULAR_RESOLUTION, -1); // 1e-7

/**
 * `|N̂ · n|` under this at a ray's hit is tangent to the surface;
 * dimensionless; host code. Basis: 1e4 × {@link ANGULAR_RESOLUTION}: a ray within about 0.6° of tangent is drawn as touching (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const SILHOUETTE_TOUCH_COS = 1e4 * ANGULAR_RESOLUTION;

/**
 * A tangent hit within this of the ray's start touches the surface there;
 * relative to a size (the model's extent); host code.
 * Basis: 10 × {@link APPROXIMATION_REL}: the tangent hit is a solved, fitted point (plan 041 P3, class 7 D3; the same value, 1e-5).
 * @internal
 */
export const SILHOUETTE_TOUCH_REL = 10 * APPROXIMATION_REL;

/**
 * Roots of a ruled face's two facing terms closer than this in the rail
 * parameter are one ruling; dimensionless (a parameter in `[0, 1]`);
 * Host code. Basis: `decades(PARAM_RESOLUTION, 2)`.
 * @internal
 */
export const SILHOUETTE_ROOT_MATCH = decades(PARAM_RESOLUTION, 2); // 1e-7

/**
 * Fraction of the way toward the domain center a degenerate normal is
 * re-read at; dimensionless; host code. Kept as dimensionless policy (plan 041 P3, class 7 D4): a share of the way across the parameter domain, far enough to leave the pole; no size enters it. Basis: `decades(PARAM_RESOLUTION, 4)`.
 * @internal
 */
export const POLE_NUDGE_FRACTION = decades(PARAM_RESOLUTION, 4); // 1e-5

/**
 * A contour that reaches less than this is noise about a pole, not an
 * outline; relative to a size (the face's extent); host code.
 * Basis: 100 × {@link APPROXIMATION_REL}: the contour is traced on sampled normals, so its noise is of the fit band (plan 041 P3, class 7 D3; the same value, 1e-4).
 * @internal
 */
export const CONTOUR_MIN_REACH_REL = 100 * APPROXIMATION_REL;

/**
 * A contour within this of a domain edge lies on it; relative to a size
 * (the parameter range); host code. Basis: {@link APPROXIMATION_REL}, the same value: a traced contour reaches a domain edge to the approximation band (plan 041 P3, relative-band class).
 * @internal
 */
export const DOMAIN_EDGE_REL = APPROXIMATION_REL;

// ─── Hosted openings ────────────────────────────────────────────────

/**
 * Overshoot of an opening's cutter either side of its host, so the cut
 * clears the host's faces; relative to the host's size (its bounds'
 * diagonal); host code. A clearance share, not a band: any
 * fraction well above resolution and below the host's thickness does. It
 * had an absolute floor of 1e-3 in model units, which on a small host
 * (diagonal under 0.05) cut well past it and could reach its neighbors;
 * the relative term alone keeps the clearance a fixed share of the host
 * at every size (plan 041 P3, class 7 D2; the same at diagonal 0.05 and
 * up).
 * @internal
 */
export const OPENING_OVERSHOOT_REL = 0.02;

/**
 * Fraction of the way toward the centroid an opening's boundary samples
 * are inset; dimensionless; host code. Kept as dimensionless policy (plan 041 P3, class 7 D4): a share of the way to the centroid, so it is relative to the opening by construction. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const OPENING_SAMPLE_INSET = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * A point this close to a glue plane is on it, and a glue probe is lifted
 * this far off it; relative to a size (the host's extent);
 * Host code. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const GLUE_PLANE_BAND_REL = APPROXIMATION_REL; // 1e-6

// ─── Offset ─────────────────────────────────────────────────────────

/**
 * An offset, ladder, wall, chain or frame-inset distance at or under this
 * multiple of the model's weld is a click without a drag, and a frame
 * inset's safe limit at or under it is none; dimensionless: relative to
 * `toleranceContext.linear`, read through `toleranceContext.linearTimes`;
 * `OffsetCore.ts` (`offsetMinDistance`, `ladderMinDistance`),
 * Host code. Basis: the user layer's `linear` (plan 041 P3,
 * class 7 D1, decision 2026-10-21 "Follow tolerance"; was 1e-6 in
 * model units; 1e-4 at the default `linear` of 1e-6, 5 mm on a 50 m model).
 * @internal
 */
export const OFFSET_MIN_DISTANCE_LINEAR = 1;

/**
 * Probe distance off a face, as a fraction of its diagonal;
 * relative to a size; `OffsetCore.ts`. Kept as stated policy (plan 041 P3, class 7 D3): any small share of the face that clears float noise serves; it is not a fit band. It had an absolute floor
 * of 1e-6 in model units, which made the probe a larger share of a face
 * whose diagonal is under 1e-3; the offset plan's own zero is relative to
 * the face, so the relative probe alone serves (plan 041 P3, class 7 D2). Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const FACE_PROBE_REL = decades(APPROXIMATION_REL, 3); // 1e-3

// ─── Projection and sections ────────────────────────────────────────

/**
 * Trace crossings closer than this are one; relative to the projection's
 * size (its largest world coordinate); host code. Basis:
 * {@link APPROXIMATION_REL}: a curved face's crossings are chord
 * approximations (plan 041 P3, absolute-length class; was 1e-6 in model
 * units).
 * @internal
 */
export const TRACE_MERGE_REL = APPROXIMATION_REL;

/**
 * Absolute floor of the edge-on ellipse gate, equal to the drawing format's
 * encoder's `ZERO_SNAP`; length in model units; host code.
 * Not on the basis: a drawing encoder's `ZERO_SNAP`, a format precision.
 * @internal
 */
export const PROJECTION_EDGE_ON_FLOOR = 1e-12;

/**
 * A sweep under this is a point, at the encoder's quantization of angles;
 * angle in radians; host code. Not on the basis: the encoder's quantization of angles, a format precision.
 * @internal
 */
export const PROJECTION_ANGLE_FLOOR = 1e-11;

/**
 * A self-loop arc whose `|sweep|` is within this of `2π` is a closed
 * circle; angle in radians; host code. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const CLOSED_ARC_SWEEP_BAND = ANGULAR_RESOLUTION;

/**
 * Pick-ray padding of a raycast bounding box; relative to a size (one plus
 * the box's diagonal); host code. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const RAYCAST_BOX_PAD_REL = APPROXIMATION_REL; // 1e-6

/**
 * Smallest far depth of a section, and least gap between neighboring
 * jogs, as a multiple of the model's weld; dimensionless: relative to
 * `toleranceContext.linear`, read through `toleranceContext.linearTimes`;
 * Host code. Basis: the user layer's `linear` (plan 041 P3,
 * class 7 D1, decisions 2026-10-21 "Follow tolerance" and "Use 100×"; was 1e-3 in
 * model units; 1e-4 at the default `linear` of 1e-6, 5 mm on a 50 m model).
 * @internal
 */
export const SECTION_MIN_GAP_LINEAR = 1e2;

/**
 * `1 − (d · r)²` under this: a grip axis and the pick ray are parallel;
 * dimensionless (a squared sine); host code. Basis: (1000 × {@link ANGULAR_RESOLUTION})², a sine of 1e-3 squared: a conditioning gate, as a near-parallel axis and ray give an unstable drag (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const GRIP_RAY_PARALLEL_SIN_SQ = (1000 * ANGULAR_RESOLUTION) ** 2;

/**
 * Least size of a section mark's arrows; length in model units;
 * Host code. Basis: `APPROXIMATION_REL * REFERENCE_SIZE`.
 * @internal
 */
export const SECTION_MARK_SIZE_FLOOR = APPROXIMATION_REL * REFERENCE_SIZE; // 1e-6

/**
 * Second node-join band of an exact section slice; relative to a size
 * (the component's extent); host code. Basis: `decades(APPROXIMATION_REL, -1)`.
 * @internal
 */
export const SECTION_JOIN_NEAR_REL = decades(APPROXIMATION_REL, -1); // 1e-7

/**
 * Third and widest node-join band of an exact section slice; relative to a
 * size (the component's extent); host code. Basis: {@link APPROXIMATION_REL}, the same value: the widest join of traced section nodes, the band traced geometry is held to (plan 041 P3, relative-band class).
 * @internal
 */
export const SECTION_JOIN_WIDE_REL = APPROXIMATION_REL;

/**
 * How far a degenerate cut is moved off a face or edge; relative to a size
 * (the solid's extent); host code. Basis: `decades(APPROXIMATION_REL, -1)`.
 * @internal
 */
export const SECTION_DEGENERATE_SHIFT_REL = decades(APPROXIMATION_REL, -1); // 1e-7

/**
 * Central-difference step of a traced section curve in its parameter;
 * dimensionless (a parameter in `[0, 1]`); host code.
 * Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const SECTION_TRACE_DIFF_STEP = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * How far the manifold soup's facets may stand from the true surface;
 * relative to a size (the cut's extent); host code. Basis: 4 × {@link RENDER_DEVIATION_REL} (plan 041 P3, class 7 D3; the same value, 4e-3): the soup is the composer's sampling, its chords at `RENDER_DEVIATION_REL` of each curve's size or the capped sampling (measured 2.4e-3 of the radius on an R 24 cylinder under the old absolute chord), so the K5 check must accept at least that sag.
 * @internal
 */
export const SECTION_SOUP_SAG_REL = 4 * RENDER_DEVIATION_REL;

/**
 * Quantum an unfilled section's trace ends are keyed to; relative to a
 * size (the traces' extent, at least 1); host code. Basis: `decades(APPROXIMATION_REL, -1)`.
 * @internal
 */
export const UNFILLED_MARKER_QUANTUM_REL = decades(APPROXIMATION_REL, -1); // 1e-7

// ─── Transform ──────────────────────────────────────────────────────

/**
 * The smallest scale factor Scale accepts; dimensionless;
 * Host code. Kept as dimensionless policy (plan 041 P3, class 7 D4): the least factor the user may scale by, quoted in the refusal ("at least 0.0001"); a ratio, so no size enters it.
 * @internal
 */
export const SCALE_MIN_FACTOR = 1e-4;

/**
 * A Context resize whose sizes all change by less than this multiple of
 * the model's weld is no change; dimensionless: relative to
 * `toleranceContext.linear`, read through `toleranceContext.linearTimes`;
 * Host code. Basis: the user layer's `linear` (plan 041 P3,
 * class 7 D1, decision 2026-10-21 "Follow tolerance"; was 1e-6 in
 * model units; 1e-4 at the default `linear` of 1e-6, 5 mm on a 50 m model).
 * @internal
 */
export const RESIZE_NOOP_LINEAR = 1;

/**
 * A face met within this part of the push from either end of it is one the
 * push ends or begins on (`SweptOverFaces`): {@link APPROXIMATION_REL} three
 * decades up, clear of what a face a hair off its plane is out by.
 * @internal
 */
export const SWEPT_OVER_END_REL = decades(APPROXIMATION_REL, 3); // 1e-3
