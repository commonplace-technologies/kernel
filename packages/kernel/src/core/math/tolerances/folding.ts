/**
 * Named tolerances of `packages/kernel/src/core/folding/` (ADR-123, rigid folding). Each
 * says its basis, a whole number of decades from a quantum (plan 041).
 * @module
 */

import { ANGULAR_RESOLUTION, APPROXIMATION_REL, PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ZERO, decades } from './basis';

/**
 * How closely each interior vertex's loop of turns must close, radians
 * (Tachi's F = I, as a rotation vector's length). Basis: `decades(UNIT_ZERO, 1)`, a hundred
 * times the solver's arithmetic floor, so Newton reaches it in a few iterations.
 * @internal
 */
export const FOLD_CLOSURE = decades(UNIT_ZERO, 1); // 1e-11

/**
 * The smallest step, radians, a fold drive halves to before it reports the
 * mechanism locked. Basis: `decades(ANGULAR_RESOLUTION, -1)`.
 * @internal
 */
export const FOLD_MIN_STEP = decades(ANGULAR_RESOLUTION, -1); // 1e-7

/**
 * The furthest, radians, the last step onto a flat-folded state turns any
 * crease (`RigidFoldSolver`'s `landShut`): several creases, each held shut
 * within {@link FOLD_MIN_STEP} of ±180°, together keep the driven one up to
 * a few such steps short (1.3e-7 measured on a bird base).
 * Basis: `decades(ANGULAR_RESOLUTION, 0)`, ten least steps.
 * @internal
 */
export const FOLD_LANDING = ANGULAR_RESOLUTION; // 1e-6

/**
 * A fold towards the marks has overshot its goal when it passes it by more
 * than this (progress, a fraction). Basis: {@link FOLD_MIN_STEP}.
 * @internal
 */
export const FOLD_OVERSHOOT = FOLD_MIN_STEP;

/**
 * A drive that stopped short (locked, or at contact) and turned no crease
 * further than this, radians, did not fold. At a singular flat state (a
 * vertex of three creases) closure is second order in the angles, so the
 * solver creeps about √{@link FOLD_CLOSURE} before it locks; this is ten
 * times that, a few thousandths of a degree.
 * Basis: {@link FOLD_CLOSURE}.
 * @internal
 */
export const FOLD_LOCKED_DRIFT = 10 * Math.sqrt(FOLD_CLOSURE);

/**
 * A crease-pattern check (Kawasaki, developability) misses by more than
 * this, degrees. The checks are advice on a pattern a person drew or a
 * file carried, not a closure the solver reaches: a FOLD file writes
 * coordinates to about six decimals, which turns a crease a hundredth of
 * the sheet long by a few thousandths of a degree, and a fold in paper
 * shows nothing near a hundredth. Basis: `decades(ANGULAR_RESOLUTION, 4)`,
 * read in degrees.
 * @internal
 */
export const FOLD_CHECK_DEGREES = decades(ANGULAR_RESOLUTION, 4); // 1e-2

/**
 * The least size a sheet is given, so tolerances scaled by it never vanish.
 * Basis: {@link PARAM_RESOLUTION}.
 * @internal
 */
export const FOLD_SCALE_FLOOR = PARAM_RESOLUTION;

/**
 * A crease folded by less than this, radians, is flat: a FOLD file says
 * so (`F`) and writes no folded frame for it. Basis: {@link ANGULAR_RESOLUTION}.
 * @internal
 */
export const FOLD_FLAT_ANGLE = ANGULAR_RESOLUTION;

/**
 * Panels closer than this, relative to the sheet's size, touch rather
 * than pass through each other: a flat-folded sheet's layers lie on one
 * another, which is no contact to stop at (ADR-123 phase 5). Well above
 * the closure ({@link FOLD_CLOSURE}) times the sheet's size, where folded
 * layers meet. Basis: `decades(RESOLUTION_REL, 1)`.
 * @internal
 */
export const FOLD_CONTACT_GAP = decades(RESOLUTION_REL, 1); // 1e-8

/**
 * Where a panel lies against another's plane in the contact check:
 * corners closer than this, relative to the sheet's size, are on it.
 * Layers folded flat lie on one another only as closely as the solver
 * leaves them: a crease is shut within {@link FOLD_MIN_STEP} of 180°,
 * so a panel's far corner stands up to that angle times the sheet's
 * size off the layer it lies on, to either side (4e-7 measured on a
 * bird base). Read to {@link FOLD_CONTACT_GAP}, that hair would be a
 * side, and a layer lifting off another the way it came would read as
 * passing through it. Penetrations shallower than this are not seen.
 * Basis: `decades(APPROXIMATION_REL, 1)`.
 * @internal
 */
export const FOLD_CONTACT_REST = decades(APPROXIMATION_REL, 1); // 1e-5

/**
 * The clearance panels keep from each other, relative to the sheet's
 * size, when a flexible fold slips at contact (`SlipContact`): twice
 * {@link FOLD_CONTACT_REST}, so a corner held at it stands off the
 * other's plane by more than the contact check's resting band and is
 * read on its side. Basis: `2 × decades(APPROXIMATION_REL, 1)`.
 * @internal
 */
export const FOLD_SLIP_GAP = 2 * FOLD_CONTACT_REST; // 2e-5

/**
 * How far outside a triangle, as a barycentric weight, a corner still
 * meets it when a flexible fold slips (`SlipContact`).
 * Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const FOLD_SLIP_FACE_MARGIN = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How far from either end, as a part of each side, two panel sides must
 * cross to meet as sides when a fold slips; nearer an end, the corner
 * there against the other's face holds them, and the sides' common
 * normal is ill-defined. Basis: `2 × decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const FOLD_SLIP_SIDE_MARGIN = 2 * decades(APPROXIMATION_REL, 4); // 2e-2

/**
 * Sides closer to parallel than this (the sine of the angle between
 * them) have no common normal to slip along. Basis:
 * `decades(ANGULAR_RESOLUTION, -3)`.
 * @internal
 */
export const FOLD_SLIP_PARALLEL = decades(ANGULAR_RESOLUTION, -3); // 1e-9

/**
 * A slipping pair standing apart by more than this part of the sheet's
 * size leaves the active set; and a pair closer than this part of the
 * gap when a step begins stands on no side yet. Basis:
 * `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const FOLD_SLIP_APART = decades(APPROXIMATION_REL, 4); // 1e-2

/**
 * A `ruled` panel with a curved side is flat when every point of its
 * boundary lies this close to its outline's plane, relative to its size.
 * Basis: `decades(RESOLUTION_REL, 1)`, the contact
 * gap's: closer than layers that touch.
 * @internal
 */
export const FOLD_PANEL_FLAT_REL = decades(RESOLUTION_REL, 1); // 1e-8

/**
 * How far, relative to its size, each panel is drawn in towards its
 * center before the contact check: panels that share a corner meet there
 * by construction, which is not passing through. Penetrations smaller
 * than this part of a panel are not seen. Basis: `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const FOLD_CONTACT_SHRINK = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * How far each panel is drawn in to tell a pair through each other from
 * one crossing only at {@link FOLD_CONTACT_SHRINK}'s resolution: a fold
 * that stopped where panels meet leaves them crossing by at most about
 * that much, and how much depends on how the panels are split into
 * triangles (a bent panel's triangles, then the same panel read back with
 * its bends drawn). Ten times the shrink. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const FOLD_CONTACT_THROUGH = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * Where a panel lies against another's plane when telling a pair through
 * each other from one crossing only at the contact check's resolution
 * (the {@link FOLD_CONTACT_THROUGH} check): ten times {@link FOLD_CONTACT_REST},
 * as that check's shrink is ten times {@link FOLD_CONTACT_SHRINK}. A fold
 * that stopped with layers on one another leaves them within about
 * {@link FOLD_CONTACT_REST} of each other's planes, and on which side of
 * it a corner falls depends on how the panels are split (a bent panel's
 * triangles, then the same panel read back with its bends drawn): read at
 * the same rest, that hair reads as through. So does a corner of a panel
 * that came down edge-first on another, left that hair below its plane
 * with the panel's far corners well off it: that check takes a corner
 * within this of a plane as on it. Basis: `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const FOLD_CONTACT_THROUGH_REST = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * Curved creases (ADR-123 D10): the steepest the drawn crease may
 * stand against the rulings, as a fraction of the mirror plane's slope.
 * At the plane's own slope the cylinder's section stands vertical and
 * folds no further; this keeps it a thousandth short of that. Basis:
 * `decades(ANGULAR_RESOLUTION, 3)`, read as a fraction.
 * @internal
 */
export const CURVED_FOLD_STEEP_MARGIN = decades(ANGULAR_RESOLUTION, 3); // 1e-3

/**
 * Curved creases in a FOLD file (ADR-123 D10, slice C4): FOLD's edges are
 * straight, so a curved crease (and a sheet's arc sides) is written as a
 * polyline straying from the curve by at most this, relative to the
 * sheet's size. Basis: `decades(APPROXIMATION_REL, 3)`: a thousandth of
 * the sheet, finer than a FOLD viewer draws and coarse enough to keep the
 * file a few dozen segments a crease.
 * @internal
 */
export const CURVED_FOLD_PATTERN_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * A crease guide line whose direction is within this of
 * π (radians) is read as direction 0, so a line and its reverse are one
 * guide. Basis: {@link ANGULAR_RESOLUTION}.
 * @internal
 */
export const CREASE_GUIDE_ANGLE = decades(ANGULAR_RESOLUTION, -3); // 1e-9

/**
 * How far, relative to the sheet's size, a crease guide
 * probes off a vertex along a ray to find the face the ray starts into.
 * Basis: {@link APPROXIMATION_REL}.
 * @internal
 */
export const CREASE_GUIDE_PROBE_REL = APPROXIMATION_REL;

/**
 * A crease is at its angle in a fold sequence's step when it is this
 * close, radians. A step read from a file is a state
 * written to about twelve digits by this program and to fewer by others,
 * so its angles agree with each other only to about this. Basis:
 * `decades(ANGULAR_RESOLUTION, 1)`, a few ten-thousandths of a degree.
 * @internal
 */
export const FOLD_STEP_ANGLE = decades(ANGULAR_RESOLUTION, 1); // 1e-5

/**
 * Two layers of a flat-folded sheet overlap when they share more than
 * this area, relative to the sheet's size squared:
 * layers that only meet along a crease or a side share a sliver of
 * rounding, not an area. Basis: `decades(RESOLUTION_REL, 2)`.
 * @internal
 */
export const FOLD_OVERLAP_REL = decades(RESOLUTION_REL, 2); // 1e-7

/**
 * How far apart the layers of a sheet folded flat are drawn, relative to
 * the sheet's size (`FoldedLayers.ts`): display only,
 * enough that the layers do not fight in the depth buffer, too little to
 * see as a gap. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const FOLD_LAYER_LIFT_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * A reshape stops when a drag step moves the dragged
 * vertex along the drag by less than this fraction of the step: the
 * constraints hold it there. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const FREEFORM_STALL_REL = decades(APPROXIMATION_REL, 3); // 1e-3

// ─── ADR-112 paper models (`packages/kernel/src/core/analysis/Paper*.ts`) ───

/**
 * How far off a seam's midpoint an inside/outside probe sits, as a
 * fraction of the seam: well inside any piece a person can cut, well
 * outside rounding. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const PAPER_PROBE_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * A seam whose run strays from its chord by no more than this fraction of
 * the chord is straight (a flap can be folded on it); two outlines closer
 * than this fraction of a seam touch rather than cross. Basis:
 * `APPROXIMATION_REL`, a part in a million, far below what a hand folds.
 * @internal
 */
export const PAPER_STRAIGHT_REL = APPROXIMATION_REL; // 1e-6

/**
 * Slack in paper layout, millimeters or relative: a part may overrun a
 * free rectangle by this, two areas this close are a tie, and a text turn
 * this small is no turn. Basis: `PARAM_RESOLUTION`.
 * @internal
 */
export const PAPER_LAYOUT_SLACK = PARAM_RESOLUTION; // 1e-9

// ─── Plan 202 K7 §6 rule 5: sheet isometry (`packages/kernel/src/core/folding/SheetIsometry.ts`) ───

/**
 * A sheet still folds from its reference when every panel side keeps its
 * length to within this fraction of the sheet's size. A rigid fold moves
 * panels as solids, so sides keep their length to rounding in the poses
 * the solver writes (closure 1e-11); a vertex dragged, a scale or an
 * auto-fold moves one by far more. Basis: `APPROXIMATION_REL`, a part in
 * a million.
 * @internal
 */
export const SHEET_ISOMETRY_REL = APPROXIMATION_REL; // 1e-6

/**
 * ... and every panel corner keeps its angle to within this, radians.
 * Basis: `ANGULAR_RESOLUTION`.
 * @internal
 */
export const SHEET_ISOMETRY_ANGLE = ANGULAR_RESOLUTION; // 1e-6

/**
 * Two placements of one vertex of a FOLD file, relative to the sheet's
 * size, are one place: a folded state developed into the plane, or crossing
 * lines of a drawing split where they meet. A file writes its coordinates to
 * about six decimals, and a folded state carries that rounding from face to
 * face across the sheet, so the band is a hundred times the part in a
 * million a sheet is otherwise held to. Basis: `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const FOLD_FILE_PLACE_REL = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * How far, degrees, a FOLD file's fold step may be moved to the nearest
 * state its sheet can take: a folded state read off coordinates a
 * simulation stretched a little, or rounded, misses closing by a few
 * tenths of a degree at most; a state further off is not the file's state
 * and is left out. Basis: `decades(ANGULAR_RESOLUTION, 6)`, read in degrees.
 * @internal
 */
export const FOLD_FILE_SETTLE_DEGREES = decades(ANGULAR_RESOLUTION, 6); // 1

/**
 * A FOLD file's frame is a folded state of its sheet only when its faces
 * keep their shape: no distance between two corners of a face changes by
 * more than this part of the sheet's size from the crease pattern. Paper
 * does not stretch; a simulation's faces stretch a little, rounding less;
 * a frame drawn between two states (corners moved in straight lines)
 * stretches its faces by percents. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const FOLD_FILE_STATE_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * The step a FOLD file's lengths are written to, as a part of the leading
 * decade of the sheet's size: fourteen significant digits of the size,
 * the same step for every coordinate (a coordinate near zero gets no
 * digits of rounding noise of its own, and a thin sheet's short side
 * keeps about twelve of its own). A unit's conversion there and back
 * moves a written length by a few parts in 1e16 of it, well inside half a
 * step, so a sheet read and written again lands on the same steps.
 * Basis: `decades(UNIT_ZERO, -1)`.
 * @internal
 */
export const FOLD_FILE_LENGTH_REL = decades(UNIT_ZERO, -1); // 1e-13

/**
 * The step, degrees, a FOLD file's fold angles are written to. Angles read
 * back off a written step's coordinates come back within about 1e-12° of
 * it, far inside half a step, so they round to the same angle. Basis:
 * `decades(ANGULAR_RESOLUTION, -3)`, read in degrees.
 * @internal
 */
export const FOLD_FILE_ANGLE_DEGREES = decades(ANGULAR_RESOLUTION, -3); // 1e-9

/**
 * A row of the sparse solve (`packages/kernel/src/core/solve`) depends on others when its
 * squared distance from their span is at most this fraction of its own
 * squared length, read off the pivots of the sparse Cholesky factor of
 * `J Jᵀ` (a relative distance of `1e-4`). Basis: `decades(UNIT_ZERO, 4)`.
 * The normal matrix squares lengths, and the factor's cancellation
 * leaves about `1e-11` on a row that truly repeats others (a planar
 * four-bar of spatial hinges, measured in Commonplace Solver, where this
 * test came from); independent rows there sit above `0.1`.
 * @internal
 */
export const RANK_FLOOR = decades(UNIT_ZERO, 4); // 1e-8
