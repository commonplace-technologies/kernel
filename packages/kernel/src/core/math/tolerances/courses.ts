/**
 * Named tolerances of course fitting (`packages/kernel/src/core/analysis/courses/`, plan
 * 113). The deviation bound is the user's; these are the
 * fractions of it the fit spends on each approximation, so the measured
 * deviation, not an estimate, is what keeps a course inside the bound.
 * @module
 */

import { ANGULAR_RESOLUTION, APPROXIMATION_REL, decades } from './basis';

/**
 * A course's section edge (cubic Béziers fitted to the skin's plane
 * section) may leave the skin by at most this fraction of the deviation
 * bound. Basis: a twentieth of the bound, so the edge spends little of the
 * bound and the developable built on it the rest.
 * @internal
 */
export const SECTION_FIT_REL = 0.05;

/**
 * Samples of each section record when it is read into a polyline, before
 * the fit. Basis: the fit's own check reads the skin by projection, so
 * this only seeds it; 64 per record resolves the turns of a building skin.
 * @internal
 */
export const SECTION_RECORD_SAMPLES = 64;

/**
 * Samples along each fitted Bézier piece where its distance to the skin
 * is measured. Basis: a cubic against a smooth section has at most a few
 * extrema of error; 12 interior points catch them.
 * @internal
 */
export const SECTION_FIT_SAMPLES = 12;

/**
 * The most pieces one course edge is split into before the fit refuses.
 * Basis: a 100 m facade at the 10 mm default bound needs tens of pieces;
 * this is the guard against a fit that does not converge.
 * @internal
 */
export const SECTION_MAX_PIECES = 4096;

/**
 * Two section records join where their ends are this close, relative to
 * the skin's size (the records of neighboring faces meet on their shared
 * edge). Basis: `decades(APPROXIMATION_REL, 1)`, ten times the
 * approximation band the section records are traced to.
 * @internal
 */
export const SECTION_JOIN_REL = decades(APPROXIMATION_REL, 1); // 1e-5

/**
 * Neighboring rulings of a course are one direction (the piece between
 * them is a cylinder, not a cone) when the sine of their angle is below
 * this. Basis: {@link ANGULAR_RESOLUTION}.
 * @internal
 */
export const COURSE_PARALLEL_SIN = ANGULAR_RESOLUTION;

/**
 * Neighboring nodes of a course's edge are split until their ideal
 * rulings turn by at most this, radians (8°). Basis: the piece between
 * two nodes is a cone through both rulings; the skew it removes is second
 * order in this angle, and the measured deviation is what decides (a
 * course over the bound narrows). On the bay skin at 10 mm, 8° against 2°
 * makes 33 courses for 31 but a quarter of the faces (1866 for 7436).
 * @internal
 */
export const COURSE_RULING_TURN = (8 * Math.PI) / 180;

/**
 * The most nodes one course may have before it refuses. Basis: a 100 m
 * course at {@link COURSE_RULING_TURN} on a tightly curved skin needs a few
 * hundred; this guards a refinement that does not converge.
 * @internal
 */
export const COURSE_MAX_NODES = 8192;

/**
 * The skin is flat at a point (any ruling serves) when its larger
 * principal curvature times the skin's size is below this. Basis:
 * {@link ANGULAR_RESOLUTION}: a bend of a microradian across the skin.
 * @internal
 */
export const COURSE_FLAT_CURVATURE_REL = ANGULAR_RESOLUTION;

/**
 * A strip's eight controls lie in one plane (it is built `planar`) when
 * each is within this fraction of the strip's size of the plane. Basis:
 * `decades(APPROXIMATION_REL, -3)`, the planarity a flat piece is cut to.
 * @internal
 */
export const COURSE_PLANAR_REL = decades(APPROXIMATION_REL, -3); // 1e-9

/**
 * Samples along each course piece (edge direction) where its distance to
 * the skin is measured. Basis: the stand-off of a cone piece varies
 * smoothly along it; 8 intervals resolve it on a piece no longer than
 * {@link COURSE_RULING_TURN} of ruling turn.
 * @internal
 */
export const COURSE_DEVIATION_SAMPLES_T = 8;

/**
 * Samples across each course piece (along its rulings). Basis: the
 * stand-off is about quadratic across the course, largest at the far
 * rail, which is always sampled; 4 intervals catch a skin that curves
 * more in the middle.
 * @internal
 */
export const COURSE_DEVIATION_SAMPLES_V = 4;

/**
 * Steps of the width search (halving past an edge of regression, then
 * shrinking to the measured bound). Basis: the stand-off is quadratic in
 * the width, so each step nearly lands; 16 is the guard.
 * @internal
 */
export const COURSE_WIDTH_SEARCH_STEPS = 16;

/**
 * The most courses one fit makes before it refuses. Basis: a 50 m tall
 * skin in courses of 25 mm; past that the skin is too curved to clad.
 * @internal
 */
export const COURSE_MAX_COURSES = 2000;

/**
 * A course's ruling is the skin's conjugate direction while that makes at
 * least this angle with the edge, radians (45°). Basis: below it the
 * conjugate ruling of a near-asymptotic edge leans toward the edge fast,
 * so it is blended toward the edge's normal (see the next).
 * @internal
 */
export const COURSE_CONJUGATE_FULL = Math.PI / 4;

/**
 * At or below this angle to the edge, radians (20°), a course's ruling is
 * the edge's normal in the tangent plane, not the conjugate. Basis: half of
 * {@link COURSE_CONJUGATE_FULL} less a margin, so the blend between them
 * turns the ruling by at most a degree a node at the default node spacing.
 * @internal
 */
export const COURSE_CONJUGATE_NONE = Math.PI / 9;

/**
 * A projection onto the skin landed on its domain's border when its
 * parameter is within this fraction of the domain of an end. Basis:
 * `decades(APPROXIMATION_REL, 0)`, far above the projection's own
 * convergence and far below a course piece's parameter span.
 * @internal
 */
export const PARAM_BORDER_REL = APPROXIMATION_REL;

/**
 * A sample stands over the skin (its offset is along the skin's normal)
 * when the cosine between its offset and the normal is at least this.
 * Basis: a projection that converged inside the domain leaves an offset
 * along the normal to `ANGULAR_RESOLUTION`; one clamped at the border
 * leaves it tilted by the overhang's angle. 0.999 is 2.6°.
 * @internal
 */
export const NORMAL_OFFSET_COS = 0.999;

/**
 * The shares of the deviation budget a course's ruling may drift off the
 * skin's (angle × width) before the course is cut by a panel joint, tried
 * in turn where the skin twists; the fit keeps the one with the fewest
 * panels for the rise covered. Basis: the rest of the budget is the
 * stand-off across the course, so a larger share makes a narrower course
 * of longer panels; from half (the stand-off and the drift equal) to
 * nine tenths, and the measured deviation is what decides.
 * @internal
 */
export const COURSE_DRIFT_SHARES: readonly number[] = [0.5, 0.7, 0.9];

/**
 * Where the skin twists under a course (its ruling blended off the
 * conjugate), nodes are split until one piece's twist, the turn the
 * projection between neighboring rulings removes, is at most this,
 * radians (1°). Basis: a panel's drift grows by it each piece, and the
 * drift times the width spends the bound (at a 0.4 m width, 7 mm a piece);
 * a panel joint restarts the drift where it would pass half the budget,
 * and the measured deviation is what decides.
 * @internal
 */
export const COURSE_TWIST_TURN = (1 * Math.PI) / 180;

/**
 * Where the skin curves the other way across a course than the region's
 * courses flare, the flare passes behind its neighbor; it may do so by at
 * most this share of the deviation bound (a quarter: 2.5 mm at the 10 mm
 * default, inside a sheet's fixing clearance). Basis: the bound itself,
 * so the allowance scales with the fit asked for.
 * @internal
 */
export const COURSE_CLASH_SHARE = 0.25;

/**
 * Over this fraction of the skin's size from each end of an open course,
 * its rulings turn toward the skin's outline, so the course ends along
 * the outline. Basis: a twentieth of the skin, about two course widths on
 * a building bay; the turned rulings no longer touch the skin to second
 * order, and the measured deviation narrows the course there.
 * @internal
 */
export const COURSE_END_BLEND_REL = 0.05;

/**
 * A new panel starts turned back past the skin's ruling by this share of
 * the drift the last panel gathered. Basis: just under 1, so the panel's
 * drift runs from about −limit to +limit (twice the length of a panel
 * started on the skin's ruling) with a margin for a twist that grows.
 * @internal
 */
export const COURSE_PANEL_SWING = 0.8;

/**
 * Samples per far-section piece a closing course's torsal root is
 * bracketed among. Basis: a section piece turns its ruling by at most
 * `COURSE_RULING_TURN`, so the residual changes sign at most once or twice
 * along it; 16 brackets each root with room to spare.
 * @internal
 */
export const COURSE_CLOSE_ROOT_SAMPLES = 16;

/**
 * Most times a closing course's nodes double while its far rail settles
 * onto the far section (each doubling quarters the chain's drift). Basis:
 * five doublings is 32 nodes for every section piece; a pair that has not
 * settled by then has no developable between them close enough, and the
 * fit lays an ordinary course.
 * @internal
 */
export const COURSE_CLOSE_MAX_DOUBLINGS = 8;
