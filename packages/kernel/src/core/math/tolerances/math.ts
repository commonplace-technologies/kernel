/**
 * Named tolerances of `packages/kernel/src/core/math/` (plan 041
 * P1–P2): each value is the literal it replaced, to the bit. A value that
 * is a basis quantum in meaning and value is not repeated here; its call
 * site reads the quantum from `./basis`.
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

import { ANGULAR_RESOLUTION, ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL, CENTRAL_DIFFERENCE_STEP, FLOAT64_EPSILON, PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ROUNDOFF, UNIT_ZERO, UNIT_ZERO_SQ, decades } from './basis';

// ─── Underflow guards and rounding-level zeros ─────────────────────

/**
 * Not a tolerance: below it a rational curve's or surface's weight
 * denominator has vanished, and it floors a relative convergence test at a
 * zero result. Dimensionless. BezierGeneralMath, BezierMath,
 * RationalBezierMath, RationalBezierSurfaceMath, TangentDevelopableMath.
 * Basis: `decades(UNIT_ZERO_SQ, 4)` (an underflow guard).
 * @internal
 */
export const VANISHING_FLOOR = decades(UNIT_ZERO_SQ, 4); // 1e-20

/**
 * Zero of an order-one quantity at the level of rounding (a determinant or
 * sine² of unit vectors, a bracket width in parameter, a damping floor);
 * dimensionless, or relative to the radius (or its square) at ArcMath's
 * length sites and to the system's scale in the solver's damping. ArcMath,
 * CurveIntersectionSolver. Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const ROUNDING_ZERO = 4 * FLOAT64_EPSILON;

/**
 * A Gauss–Newton step that moved the parameters by less than this has
 * stalled. Dimensionless (parameter). CurveIntersectionSolver. Basis: UNIT_ROUNDOFF (½ × FLOAT64_EPSILON), a rounding bound (plan 041 P3, rounding class; was 1e-16).
 * @internal
 */
export const PARAM_STEP_STALL = UNIT_ROUNDOFF;

// ─── Arcs and circles ──────────────────────────────────────────────

/**
 * Slack at either end of an arc's angular span: an angle this far outside
 * an end reads as that end. Angle in radians. ArcMath
 * (`isAngleInArcSpan`, `angleToParameter`, the three-point arc's sweep).
 * Basis: {@link PARAM_RESOLUTION}: two computed values of one angle (plan 041 P3, dimensionless class; was 1e-10).
 * @internal
 */
export const ARC_SPAN_ANGLE_SLACK = PARAM_RESOLUTION;

/**
 * A ray whose direction's dot with an arc's unit normal is at most this is
 * parallel to the arc's plane. Dimensionless. ArcMath. Basis: {@link UNIT_ZERO}: the test guards the ray-plane division, so it is arithmetic zero (plan 041 P3, dimensionless class; was 1e-10).
 * @internal
 */
export const RAY_PLANE_PARALLEL_DOT = UNIT_ZERO;

/**
 * Arc intersection slack relative to the arc radius (to the power of the
 * test's dimension). Relative to a size. ArcMath (`ARC_INTERSECT_REL`).
 * 10 × RESOLUTION_REL. Basis: `decades(RESOLUTION_REL, 1)`.
 * @internal
 */
export const ARC_INTERSECTION_REL = decades(RESOLUTION_REL, 1); // 1e-8

/**
 * Root slack of a line × circle intersection, relative to the radius: the
 * discriminant (a length²) takes it times `r²`, the tangency test on
 * √disc times `r`. Relative to a size. ArcMath. Basis: `decades(RESOLUTION_REL, -1)`.
 * @internal
 */
export const LINE_CIRCLE_ROOT_REL = decades(RESOLUTION_REL, -1); // 1e-10

/**
 * How far off an arc's plane a plane × plane line hit may lie, relative to
 * the radius. Relative to a size. ArcMath. Basis: `APPROXIMATION_REL`, by value:
 * a band on exact geometry, not a fit.
 * @internal
 */
export const LINE_CIRCLE_PLANE_REL = APPROXIMATION_REL; // 1e-6

// ─── Bézier curves ─────────────────────────────────────────────────

/**
 * A derivative coefficient of a cubic Bézier below this, relative to the
 * control net's extent, is zero. Relative to a size. BezierMath. Basis: 32 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-14).
 * @internal
 */
export const BEZIER_DERIVATIVE_ZERO_REL = 32 * FLOAT64_EPSILON;

/**
 * A Bézier chord whose squared length is below this times the control
 * net's extent squared is degenerate. Squared length, relative to the
 * extent squared. BezierMath. Basis: `decades(RESOLUTION_REL ** 2, -2)`.
 * @internal
 */
export const BEZIER_DEGENERATE_CHORD_SQ_REL = decades(RESOLUTION_REL ** 2, -2); // 1e-20

/**
 * Lang–Röschel ladder check on `|tripleProduct| / (|e_j|·|d_j|·|d_{j+1}|)`.
 * Dimensionless. BezierMath (`LANG_ROSCHEL_TOLERANCE`). Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const LANG_ROSCHEL_LADDER_RATIO = ANGULAR_RESOLUTION;

// ─── Ellipses ──────────────────────────────────────────────────────

/**
 * Relative accuracy of `ellipseLength`. Relative to a size. EllipseMath.
 * 8192 × UNIT_ROUNDOFF (`2⁻⁴⁰`). Basis: `2 ** 13 * UNIT_ROUNDOFF`.
 * @internal
 */
export const ELLIPSE_LENGTH_REL = 2 ** 13 * UNIT_ROUNDOFF; // 2 ** -40

/**
 * Residual of the arc-length inversion, relative to the ellipse's total
 * length. Relative to a size. EllipseMetric. 524288 × UNIT_ROUNDOFF
 * (`2⁻³⁴`). Basis: `2 ** 19 * UNIT_ROUNDOFF`.
 * @internal
 */
export const ELLIPSE_ARC_LENGTH_INVERSE_REL = 2 ** 19 * UNIT_ROUNDOFF; // 2 ** -34

// ─── Curve × curve intersection ────────────────────────────────────

/**
 * Two tangents closer than this sine are parallel and the contact is
 * flagged tangent. Dimensionless. CurveIntersection (`TANGENT_SIN`).
 * Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const CROSSING_TANGENT_SIN = ANGULAR_RESOLUTION;

/**
 * The legacy cutter's parameter slack past a segment's end for a line ×
 * line crossing. Dimensionless (parameter). CurveIntersection. Kept as dimensionless policy (plan 041 P3, class 7 D4): a share of the segment's normalized parameter, so it is relative to the segment by construction. Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const LINE_CROSSING_PARAM_SLACK = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * The cutter's parallel gate on `sin²θ` of two segments for a line × line
 * crossing. Dimensionless. CurveIntersection. Basis: 1e4 × {@link ANGULAR_RESOLUTION_SQ}, that is (100 × {@link ANGULAR_RESOLUTION})², the square of the default coplanar angle (1e-4 rad), written so as to keep the value to the bit. Fixed: the kernel does not follow the runtime angular setting (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const LINE_PARALLEL_SINSQ = 1e4 * ANGULAR_RESOLUTION_SQ;

/**
 * Two roots whose parameters differ (summed over both curves) by more than
 * this are distinct, so a pair of them marks a tangency. Dimensionless
 * (parameter). CurveIntersectionSolver. Basis: `decades(PARAM_RESOLUTION, 2)`.
 * @internal
 */
export const DISTINCT_ROOT_PARAM = decades(PARAM_RESOLUTION, 2); // 1e-7

/**
 * The curve × curve solver's first flatness target, relative to the pair's
 * extent. Relative to a size. CurveIntersectionSolver. Kept (plan 041 P3, class 7 D3): a starting target the solver refines down to its tolerance, so the result does not depend on it. Basis: `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const FIRST_FLATNESS_REL = decades(APPROXIMATION_REL, 4); // 1e-2

/**
 * Central-difference step of the curve × curve Newton Jacobian (one-sided
 * at the ends). Dimensionless (parameter). CurveIntersectionSolver. Basis:
 * {@link CENTRAL_DIFFERENCE_STEP} (plan 041 P3, finite-difference class;
 * was 1e-7, below the central optimum).
 * @internal
 */
export const NEWTON_FD_STEP = CENTRAL_DIFFERENCE_STEP;

// ─── Ruled strips ──────────────────────────────────────────────────

/**
 * A clipped `(u, v)` piece of less area than this is a sliver and is
 * dropped. Dimensionless (parameter area). RuledStripTrim
 * (`UV_SLIVER_AREA`). Basis: `decades(PARAM_RESOLUTION ** 2, 4)`.
 * @internal
 */
export const UV_SLIVER_AREA_MIN = decades(PARAM_RESOLUTION ** 2, 4); // 1e-14

/**
 * The sine of the angle between an ellipse's two conjugate semi-diameters
 * below which they are written as its principal axes instead
 * (`principalIfSkewed`): nearly parallel, they read a point's angle
 * through a Gram determinant that cancels to a fraction of its size (a
 * plane 1e-7 rad off a cylinder's axis: semi-diameters 7e6 long, 1e-14
 * from antiparallel). Dimensionless. EllipseMath. Basis:
 * `decades(ANGULAR_RESOLUTION, 3)`.
 * @internal
 */
export const ELLIPSE_SKEW_SIN = decades(ANGULAR_RESOLUTION, 3); // 1e-3

/**
 * The least nonzero coordinate magnitude the floating-point exact
 * predicates take, `2^-212 ≈ 1.5e-64` (`ExactRange.ts` derives why nothing
 * overflows or underflows inside it; coordinates outside get their sign
 * from integers). A bound of the double format, not a tolerance. Basis:
 * `UNIT_ROUNDOFF ** 4`.
 * @internal
 */
export const EXACT_RANGE_MIN = UNIT_ROUNDOFF ** 4;

/**
 * The greatest coordinate magnitude the floating-point exact predicates
 * take, `2^212 ≈ 6.6e63`. Basis: `1 / UNIT_ROUNDOFF ** 4`.
 * @internal
 */
export const EXACT_RANGE_MAX = 1 / EXACT_RANGE_MIN;

/**
 * The fast stages of `orient2d` and `orient3d` trust a product of two
 * coordinate differences while its magnitude is in
 * `[2^-954, 2^954]` (or it is an exact zero): normal, with its error bound
 * (`≈ 2^-52` times it) normal too. A bound of the double format. Basis:
 * `UNIT_ROUNDOFF ** 18`.
 * @internal
 */
export const EXACT_PRODUCT_MIN = UNIT_ROUNDOFF ** 18;

/**
 * Upper end of {@link EXACT_PRODUCT_MIN}'s range, `2^954`. Basis:
 * `1 / UNIT_ROUNDOFF ** 18`.
 * @internal
 */
export const EXACT_PRODUCT_MAX = 1 / EXACT_PRODUCT_MIN;

/**
 * `orient3d`'s fast stage needs its permanent in `[2^-689, 2^689]` and
 * each `z` difference at most {@link EXACT_Z_DIFFERENCE_MAX}: then nothing
 * overflows, and the bound's second-order term,
 * `56·ε²·permanent ≥ 2^-789`, covers the absolute error of up to nine
 * products that fall below the normal range (`≤ 2^-1075` each, scaled by
 * at most `2^265`: `< 2^-806`). A bound of the double format. Basis:
 * `UNIT_ROUNDOFF ** 13`.
 * @internal
 */
export const EXACT_PERMANENT_MIN = UNIT_ROUNDOFF ** 13;

/**
 * Upper end of {@link EXACT_PERMANENT_MIN}'s range, `2^689`. Basis:
 * `1 / UNIT_ROUNDOFF ** 13`.
 * @internal
 */
export const EXACT_PERMANENT_MAX = 1 / EXACT_PERMANENT_MIN;

/**
 * The greatest `z` difference `orient3d`'s fast stage takes, `2^265`
 * ({@link EXACT_PERMANENT_MIN} says why). Basis: `1 / UNIT_ROUNDOFF ** 5`.
 * @internal
 */
export const EXACT_Z_DIFFERENCE_MAX = 1 / UNIT_ROUNDOFF ** 5;

/**
 * Least step in a rail pair's normalized `(u, v)` between two feet of one
 * point that makes them feet on two sheets of a surface whose rulings
 * cross, not one foot refined twice. Dimensionless. RailPairEval. Basis:
 * `decades(PARAM_RESOLUTION, 6)`.
 * @internal
 */
export const RAIL_PAIR_OTHER_SHEET_STEP = decades(PARAM_RESOLUTION, 6); // 1e-3
