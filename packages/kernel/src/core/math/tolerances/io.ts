/**
 * The named tolerances of `packages/kernel/src/core/io/` (plan 041
 * P2): import, export and the generated-import readers.
 *
 * Each value equals, to the bit, the literal it replaced. A value marked
 * "format precision" is a tolerance of a file format: what the format
 * states, or the precision an export is written to.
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
import { APPROXIMATION_REL, FLOAT32_UNIT_ROUNDOFF, FLOAT64_EPSILON, PARAM_RESOLUTION, REFERENCE_SIZE, RESOLUTION_REL, UNIT_ZERO, UNIT_ZERO_SQ, decades } from './basis';
import { RENDER_DEVIATION_REL } from './halfEdge';
import * as libm from '../fdlibm';

// ── format precision ────────────────────────────────────────────────────

/**
 * The least an IFC file's own precision is taken to be when the reader welds its points, in meters (`ifcReader`): a file that states a finer precision, or none, is read at 1 µm. Format precision: building models are drawn to the millimeter.
 * @internal
 */
export const IFC_LENGTH_FLOOR = APPROXIMATION_REL;

/**
 * The least a LandXML file's precision is taken to be, in meters (kernel-civil's `landXmlRead`): half the last digit a file writes, but never finer than 1 µm. Format precision.
 * @internal
 */
export const LANDXML_LENGTH_FLOOR = APPROXIMATION_REL;

/**
 * The least miss, in meters, a LandXML alignment segment's computed end may have from the end the file states before the alignment is refused (kernel-civil's `landXmlRead`): a millimeter, the precision alignments are designed to. Format precision.
 * @internal
 */
export const LANDXML_ALIGNMENT_MISS_FLOOR = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How far a conversion unit's factor may stand from buildingSMART's table before the file counts as breaking rule PJS001 (`ifcRules`), as a share of the factor: one part per million, as the rule's own check takes it. Format precision.
 * @internal
 */
export const IFC_UNIT_FACTOR_REL = APPROXIMATION_REL;

/**
 * The least distance a STEP vertex may lie off its edge's curve and still be read as its end, in the IR's length unit (`stepReader`), when the file's own uncertainty is smaller. Format precision: STEP writers state their uncertainty; this floor covers a file that states none.
 * @internal
 */
export const STEP_VERTEX_ON_CURVE_FLOOR = 1e-9;

/**
 * How many times the farthest a STEP edge is seen to lie off its curved face's surface the reader's fit tolerance is at least (`stepBrep`): the shell's trims are checked against their edges at that tolerance (`brepShell`, {@link SHELL_TRIM_EDGE_GAP_REL}), and the edge is sampled more finely there than where it was measured. Fit.
 * @internal
 */
export const STEP_OFF_SURFACE_FIT = 2;

/**
 * Where along each edge of a STEP B-spline face the reader measures how far the edge lies off the face's surface, as fractions of the edge (`stepBrep`): its eighths (its ends are its vertices, on the faces' corners). Sampling.
 * @internal
 */
export const STEP_OFF_SURFACE_PROBES: readonly number[] = [1 / 8, 2 / 8, 3 / 8, 4 / 8, 5 / 8, 6 / 8, 7 / 8];

/**
 * How many of the file's uncertainties a STEP vertex may lie off its edge's curve (`stepReader`). Format precision: room for a writer that put its vertices within its uncertainty of both curves at a joint.
 * @internal
 */
export const STEP_VERTEX_ON_CURVE_UNCERTAINTIES = 10;

/**
 * The least tolerance a STEP body's trims are fitted to and checked by, relative to the body's size (`stepBrep`): a trim not along a parameter line of its face's NURBS form is fitted (ADR-131 D5), and a file's stated uncertainty (OpenCASCADE writes 1e-7 mm) can be far below what a cubic fit needs. Fit: the import's approximation.
 * @internal
 */
export const STEP_FIT_REL = APPROXIMATION_REL;

/**
 * How near a sphere cap's rim may come to its pole, and how far the file's pole vertex may be from it, at most, relative to the sphere's radius (`stepBrep` capPlan), where the body's fit tolerance is wider: a loose file's fit tolerance (vertices tens of µm off their curves on ABC 0007 72779) can be wider than a whole small sphere (a 0.15 mm dimple), which would put every rim on its pole. Fit: a sphere's own scale. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const STEP_CAP_POLE_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How many times an offset surface's fit may cut its pieces in half where it is off (`stepOffsetSurface`): its bound on the fit's size. A count, not a length.
 * @internal
 */
export const STEP_OFFSET_REFINES = 6;

/**
 * How many more times an extrusion's offset may cut its pieces in half on toward its aim, once within the fit's tolerance (`stepOffsetSurface`). A count, not a length.
 * @internal
 */
export const STEP_OFFSET_AIM_REFINES = 4;

/**
 * How many samples an offset surface's least-squares fit takes along each of its pieces, a direction at a time (`stepOffsetSurface`); its error is checked halfway between them. A count, not a length.
 * @internal
 */
export const STEP_OFFSET_SAMPLES_PER_PIECE = 6;

/**
 * The tolerance an offset surface is fitted to, relative to its base's size (`stepOffsetSurface`): a tenth of the ADR-126 cap, so the fit's error, measured into its edges' tolerance as any edge's distance from its surface is, leaves the cap room. Fit: ten times the import's approximation.
 * @internal
 */
export const STEP_OFFSET_FIT_REL = 10 * APPROXIMATION_REL;

/**
 * What the fit of an extrusion's offset aims for, relative to its base's size (`stepOffsetSurface`): it refines toward
 * this across the extrusion and is accepted within {@link STEP_OFFSET_FIT_REL}. On a thin wall (an offset a millimeter from its base) a fit only
 * within the cap shifts the wall by a tenth of a micron on average, which is a part in 10⁵ of its volume (ABC 74306).
 * @internal
 */
export const STEP_OFFSET_AIM_REL = APPROXIMATION_REL / 10;

/**
 * Points a STEP trim is sampled at to carry it into its face's `(u, v)` (`stepBrep`). Format precision: enough to unwrap an angle along any edge of a quarter turn or less per sample.
 * @internal
 */
export const STEP_TRIM_SAMPLES = 32;

/**
 * How near, relative to the body's size, a fitted STEP trim's `(u, v)` curve is carried to its edge's own place on the face (`stepBrep`), past what the fit is checked by ({@link STEP_FIT_REL}, or ten of the file's uncertainties). The trims bound the face's area, volume and centroid, so a fit only within a loose file's uncertainty (NIST CTC 01 states 0.05 mm) moves them by about 1e-6 of their size. Past {@link STEP_TRIM_AIM_DEPTH} halvings a piece within the check is kept. Fit: ten times the resolution.
 * @internal
 */
export const STEP_TRIM_AIM_REL = 10 * RESOLUTION_REL;

/**
 * Halvings a fitted STEP trim may take toward {@link STEP_TRIM_AIM_REL} (`stepBrep`): a cubic piece's deviation falls sixteenfold a halving, so this many take a fit at ten of a loose file's uncertainties to about 1e-8 of a part's size, and a trim inverted only to a coarser precision is not cut into thousands of pieces. Fit.
 * @internal
 */
export const STEP_TRIM_AIM_DEPTH = 6;

/**
 * Halvings a fitted STEP trim may take before the body is refused (`stepBrep`). Fit.
 * @internal
 */
export const STEP_TRIM_FIT_DEPTH = 12;

/**
 * The step, as a fraction of a fitted piece, of the finite difference that gives its end tangents (`stepBrep`). Fit. Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const STEP_TRIM_TANGENT_STEP = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * How far apart, relative to the span of each direction, two trim ends in a B-spline face's `(u, v)` may be and still meet, and a trim may lie from a side of the domain and still be on it (`stepBrep`, ADR-131 S3). Fit: the import's approximation.
 * @internal
 */
export const STEP_UV_GAP_REL = APPROXIMATION_REL;

/**
 * Samples per direction of the coarse search that starts a point's inversion onto a B-spline surface (`stepBrep`). Format precision: one start per knot span or better for the nets STEP writers emit.
 * @internal
 */
export const STEP_INVERT_GRID = 16;

/**
 * How many of that search's local minima, nearest first, a point's inversion starts from, the nearest result kept (`stepTrimChains` invertOn): a point near a domain's end may lie in another basin than the grid's best (ABC 00061778, 00062180). Fit: the basins a bicubic patch net shows a point near its rim.
 * @internal
 */
export const STEP_INVERT_SEEDS = 4;

/**
 * How many times finer the grid is that a point's inversion starts again from when the first one ends farther off the surface than its approximation (`stepTrimChains` invertOn): Onshape's surfaces run on past their faces, and a point near a face's rim may lie in a basin no point of the coarse grid is in (ABC 00062010). Format precision: a few starts per knot span of such a net.
 * @internal
 */
export const STEP_INVERT_REFINE = 4;

/**
 * Newton steps a point's inversion onto a B-spline surface may take (`stepBrep`). Fit.
 * @internal
 */
export const STEP_INVERT_STEPS = 40;

/**
 * Halvings that place where a trim with no pcurve crosses a closed B-spline surface's seam (`stepBrep`): a sample step of the trim cut to 2⁻⁴⁸ of itself. Fit.
 * @internal
 */
export const STEP_SEAM_BISECTIONS = 48;

/**
 * How many fit tolerances of a trim's run beside a surface's seam are taken straight onto it where the surface's two sides do not quite meet there (`stepSeamCrossing`): a surface is taken as closed when they meet within one, so a few stand clear of the gap. A count. Fit.
 * @internal
 */
export const STEP_SEAM_BRIDGE = 8;

/**
 * Points between each two samples of a curved trim at which its `θ` is read again for its face's extent (`stepBrep`): a trim that turns back between samples (ABC 00062121: a B-spline dipping 1.2e-3 rad past its samples' least `θ` on a cylinder nearly all the way round) reaches past them. Format precision.
 * @internal
 */
export const STEP_THETA_BULGE_SAMPLES = 8;

/**
 * How near a sphere's pole, as a fraction of its radius, a face's samples may come before the sphere is taken about another axis (`sphereAwayFromPoles`): nearer, a trim between two samples may sweep round the pole by half a turn (ABC 00076043: an edge 2.2% of the radius from the pole, its `θ` past the face's extent). About 3°. Fit.
 * @internal
 */
export const STEP_SPHERE_POLE_NEAR_REL = 0.05;

/**
 * The most a B-spline face's ends may part, or a side's points spread, and still count as closed or as a pole, relative to the face's control net's size (`stepBrep`): the file's tolerance alone would close or pinch a sliver narrower than it (NIST FTC 07 holds one 0.04 × 0.16 mm against 0.05 mm). Fit. Basis: `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const STEP_CLOSURE_NET_REL = decades(APPROXIMATION_REL, 4); // 1e-2

/**
 * Magnitudes below this are written as exactly `0` in a drawing document; length in plane units (the drawing export). Format precision.
 * @internal
 */
export const DRAWING_ZERO_SNAP = 1e-12;

/**
 * How far short of half its chord an arc course's radius may fall and still span it, relative to the half chord (site reader). Format precision: the site format's own validation slack, so a site its writer made is never refused here.
 * @internal
 */
export const MAPS_SITE_ARC_SPAN_REL = 1e-9;

/**
 * The absolute tolerance assumed for a `.3dm` file that states none, Rhino's default; length in the file's units (the host's 3DM reader). Format precision. Kept as format policy (plan 041 P3, class 7 D5): Rhino's own default, in the file's units.
 * @internal
 */
export const RHINO_DEFAULT_ABSOLUTE_TOLERANCE = 1e-3;

/**
 * ADR-023's chord deviation for IFC export, 0.1 mm; length in meters (IFC exporter). Format precision. Kept as format policy, a fixed 0.1 mm at every model size (plan 041 P3, class 7 D5; decision 2026-10-21, "Keep 0.1 mm").
 * @internal
 */
export const IFC_EXPORT_CHORD_DEVIATION = 1e-4;

/**
 * ADR-114 D4's STEP export tolerance as a share of the size written; relative to a size (`StepExporter.stepTolerance`). Format precision.
 * @internal
 */
export const STEP_EXPORT_TOLERANCE_REL = 1e-7;

/**
 * ADR-114 D4's least STEP export tolerance; length in model units (`StepExporter.stepTolerance`). Format precision.
 * @internal
 */
export const STEP_EXPORT_TOLERANCE_FLOOR = 1e-9;

/**
 * ADR-115 D3's finest chord of a print export, 0.01 mm; length in meters (mesh print export). Format precision. Kept as format policy (plan 041 P3, class 7 D5): ADR-115 D3's printer resolution.
 * @internal
 */
export const PRINT_CHORD_FLOOR_METERS = 1e-5;

/**
 * ADR-115 D3's print chord as a share of the size written; relative to a size (mesh print export). Format precision. Kept as format policy (plan 041 P3, class 7 D5): already a share of the size written.
 * @internal
 */
export const PRINT_CHORD_REL = 1e-4;

/**
 * ADR-115 D3's coarsest chord of a print export, 5 mm; length in meters (mesh print export). Format precision. Kept as format policy (plan 041 P3, class 7 D5; decision 2026-10-21 "print stays as it is"): the absolute render deviation the print chord was clamped to, kept when that constant went.
 * @internal
 */
export const PRINT_CHORD_CAP_METERS = 5e-3;

/**
 * A drawing's chord as a share of its sheet: the larger extent of the orthographic camera's frame (projection cache, the drawing export); relative to a size. Format precision. Kept as format policy (plan 041 P3, class 7 D5; decided 2026-10-21: "the drawing follows the sheet"): a frame printed across a 400 to 840 mm sheet puts the chord at 0.1 to 0.2 mm of paper, under the 0.25 mm solid pen at any drawing scale; the 20-unit default frame keeps the 5e-3 it had.
 * @internal
 */
export const DRAWING_SHEET_CHORD_REL = 2.5e-4;

// ── Drawing export and underlay import ──────────────────────────────────

/**
 * Coincidence of two edge-run ends in the whole-run test; relative to the drawing's extent in plane units (the drawing export). Basis: {@link RESOLUTION_REL}: the ends are exact plane images (plan 041 P3, absolute-length class; was 1e-9 in plane units).
 * @internal
 */
export const DRAWING_RUN_ENDPOINT_REL = RESOLUTION_REL;

/**
 * How far a traced silhouette's points may lie off the circle certified for it; relative to the radius (the drawing export). 10 × RESOLUTION_REL. Basis: `decades(RESOLUTION_REL, 1)`.
 * @internal
 */
export const DRAWING_CIRCLE_CERT_REL = decades(RESOLUTION_REL, 1); // 1e-8

/**
 * Zero for a degenerate underlay entity: a length, squared length or sweep at or below it is none; length in model units, also squared length and angle in radians (the underlay import). Basis: `UNIT_ZERO`.
 * @internal
 */
export const UNDERLAY_DEGENERATE = UNIT_ZERO; // 1e-12

// ── generated import ────────────────────────────────────────────────────

/**
 * The builder's least weld of imported points, where the source states a smaller tolerance or none (ADR-041 amendment 2026-10-20); relative to the definition's diagonal (`buildFromImportIR.buildDefinitions`). RESOLUTION_REL.
 * @internal
 */
export const IMPORT_WELD_REL = RESOLUTION_REL;

/**
 * The widest seam of an imported open sheet that is closed as one (`soupSeams.closeSeams`): its two sides within the model's linear tolerance are one side (ADR-126); relative to the definition's diagonal. APPROXIMATION_REL.
 * @internal
 */
export const IMPORT_SEAM_REL = APPROXIMATION_REL;


/**
 * The least plausible model diagonal of an import; length in meters (`oracle`'s `extent` check). Not on the basis: a plausibility bound in meters, not a model-unit band.
 * @internal
 */
export const IMPORT_MIN_EXTENT_METERS = 1e-4;

/**
 * The greatest plausible model diagonal of an IFC import; length in meters (`oracle`'s `extent` check). IFC 4.3
 * describes roads, railways and terrain, whose models run for tens of kilometers; 1,000 km still catches a file
 * read in the wrong unit. Not on the basis: a plausibility bound in meters, not a model-unit band.
 * @internal
 */
export const IFC_MAX_EXTENT_METERS = 1e6;

/**
 * The least length a size-relative band, or the size it is taken of, may be, so it stays positive; length in model units (`oracle`, the host's 3DM reader, `io/brep/BrepGeometry`). Basis: `UNIT_ZERO * REFERENCE_SIZE`.
 * @internal
 */
export const IO_LENGTH_FLOOR = UNIT_ZERO * REFERENCE_SIZE; // 1e-12

/**
 * Two trim pieces meet in `(u, v)` within this share of the domain; dimensionless, relative to the domain's diagonal (`oracle`'s trim check). `TOLERANCES.paramTrimJoinRel`.
 * @internal
 */
export const TRIM_JOIN_REL = TOLERANCES.paramTrimJoinRel;

/**
 * How far a render-mesh point may lie off its edge, float precision rather than the file's tolerance; relative to the model's extent (the host's 3DM reader). 2 × APPROXIMATION_REL. Basis: `2 * APPROXIMATION_REL`.
 * @internal
 */
export const RHINO_RENDER_MESH_ON_EDGE_REL = 2 * APPROXIMATION_REL; // 2e-6

/**
 * The finite-difference step of the point-inversion Newton iteration; relative to the parameter span (the host's 3DM reader). 100 × PARAM_RESOLUTION. Basis: `decades(PARAM_RESOLUTION, 2)`.
 * @internal
 */
export const RHINO_NEWTON_DIFF_STEP_REL = decades(PARAM_RESOLUTION, 2); // 1e-7

/**
 * Below this share of `a·d` the Newton iteration's Gram determinant is singular; dimensionless (the host's 3DM reader). Basis: 32 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-14).
 * @internal
 */
export const RHINO_NEWTON_SINGULAR_DET_REL = 32 * FLOAT64_EPSILON;

/**
 * A Newton step shorter than this share of the parameter span has converged; relative to the parameter span (the host's 3DM reader). Basis: 512 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-13).
 * @internal
 */
export const RHINO_NEWTON_CONVERGED_REL = 512 * FLOAT64_EPSILON;

/**
 * Below this ratio of its squared speed to the other direction's, a surface's parameter direction is collapsed to a pole; dimensionless (the 3DM writer). Basis: `decades(UNIT_ZERO_SQ, 4)`: a squared ratio, so the square of 1e-10.
 * @internal
 */
export const RHINO_WRITE_POLE_SPEED_SQ = decades(UNIT_ZERO_SQ, 4); // 1e-20

/**
 * How near two rows of a surface's control net must lie for the surface to be written closed in that direction, as a share of the file's tolerance (the 3DM writer). Basis: `decades(APPROXIMATION_REL, 3)`: a thousandth of the tolerance, so a net closed by construction is never taken for one that only nearly closes.
 * @internal
 */
export const RHINO_WRITE_CLOSED_NET_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * A point-inversion step that moves a parameter less than this share of its domain has stalled (the 3DM writer). Basis: 8 × FLOAT64_EPSILON, a rounding bound: a step that small only rounds.
 * @internal
 */
export const RHINO_WRITE_STALLED_STEP_REL = 8 * FLOAT64_EPSILON;

/**
 * The chord deviation of a curved face sampled over its trim; relative to the surface's size (the host's 3DM reader). Basis: 2 × {@link RENDER_DEVIATION_REL} (plan 041 P3, class 7 D3; the same value, 2e-3): how finely an import samples a curved face, floored by the file's own tolerance; it is of the order of the deviation the face is drawn at, and is an approximation of the import, not a fit residual.
 * @internal
 */
export const RHINO_SAMPLE_CHORD_REL = 2 * RENDER_DEVIATION_REL;

/**
 * How far short of a side's end a perimeter parameter is held, so it stays on that side; dimensionless (`brepShell`). Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const SHELL_SIDE_PARAM_INSET = 4 * FLOAT64_EPSILON;

/**
 * The least tolerance a joined face's trim is given; relative to the file's tolerance (`brepShell`). Kept as stated policy (plan 041 P3, class 7 D3): a share of the file's own stated tolerance, which carries the file's scale, not a fit band.
 * @internal
 */
export const SHELL_TRIM_TOLERANCE_FLOOR_REL = 1e-3;

/**
 * How far a joined face's trim may lie from its edge, in the reader's fit tolerances (`brepShell`): an edge may lie off its face's surface by the fit tolerance (a file's edge is checked that far), and the trim, on the surface, is fitted to a quarter of it on top (NIST CTC 04 has an edge 0.0502 mm off its sphere against 0.05). Fit.
 * @internal
 */
export const SHELL_TRIM_EDGE_GAP_REL = 1.25;

/**
 * How far apart in `(u, v)` two trims of a joined face's loop may end and still be made to meet exactly, relative to the domain's size in each parameter (`brepShell`): a reader's fitted trims meet within its own uv resolution, the kernel checks to its join resolution. Fit: the import's approximation.
 * @internal
 */
export const SHELL_TRIM_SNAP_REL = APPROXIMATION_REL;

/**
 * The step beside a trim's middle at which its inside and outside probes are placed; relative to the domain's diagonal (`brepShell`). Basis: 100 × {@link APPROXIMATION_REL}: the probes must clear the trim's fitted curve by more than its fit band (plan 041 P3, class 7 D3; the same value, 1e-4).
 * @internal
 */
export const TRIM_PROBE_STEP_REL = 100 * APPROXIMATION_REL;

/**
 * How far along the step from a trim's middle to its probe a crossing of a trim counts (`brepShell.trimProbes`), as a fraction of the step: nearer, it is the trim's own polyline at its middle. Sampling. Basis: `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const TRIM_PROBE_OWN_LINE = decades(APPROXIMATION_REL, 4); // 1e-2

/**
 * The parameter offset either side of a trim piece's middle that gives its direction; dimensionless (`brepShell`). Kept as dimensionless policy (plan 041 P3, class 7 D4): a direction probe in the trim's normalized parameter (the class-3 kind); no size enters it. Basis: `decades(PARAM_RESOLUTION, 6)`.
 * @internal
 */
export const TRIM_PROBE_TANGENT_STEP = decades(PARAM_RESOLUTION, 6); // 1e-3

/**
 * How near the parameter line a trimmed face on a closed surface is cut along may come to a trim's end, or graze a trim, before another line is tried; relative to the closed direction's span (`rhino3dmSeamCut`). Basis: 100 × {@link APPROXIMATION_REL}, as {@link TRIM_PROBE_STEP_REL}: the line must clear the trims by more than their fit band.
 * @internal
 */
export const SEAM_CUT_CLEARANCE_REL = 100 * APPROXIMATION_REL;

/**
 * How near a seam cut's clockwise reading of a face's loops and the other frame's reading must come to covering the whole surface between them, relative to its `(u, v)` area, for the face to be read as marked the other way round from its loops (`brepShell`, ABC 00069314). Basis: 1000 × {@link APPROXIMATION_REL}: the areas are of trims sampled sixteen points a piece, whose chords cut the curves' bulges by far more than their fit band.
 * @internal
 */
export const SEAM_COMPLEMENT_REL = 1000 * APPROXIMATION_REL;

/**
 * Of a band's new seam (`stepBandSeam`), the part either end takes: a loop point that near an end, relative to the seam's length, is that end, not a meeting that blocks the seam. Basis: {@link APPROXIMATION_REL}: the ends are the loops' own vertices, read to the files' fit.
 * @internal
 */
export const BAND_SEAM_END_REL = APPROXIMATION_REL;

// ── IFC ─────────────────────────────────────────────────────────────────

/**
 * How far a point may lie off a planar face's plane for the face to be written as one polygon; relative to the mesh's size (IFC exporter). 100 × RESOLUTION_REL. Basis: `decades(RESOLUTION_REL, 2)`.
 * @internal
 */
export const IFC_COPLANAR_REL = decades(RESOLUTION_REL, 2); // 1e-7

/**
 * A placement's x axis, made square to its unit z, is parallel to z below this squared length; squared length (IFC space import). 10⁴ × UNIT_ZERO_SQ. Basis: `decades(UNIT_ZERO_SQ, 4)`.
 * @internal
 */
export const IFC_PLACEMENT_AXIS_DEGENERATE_SQ = decades(UNIT_ZERO_SQ, 4); // 1e-20

// ── print, host-model reference ─────────────────────────────────────────

/**
 * The least placement scale a print chord is divided by; dimensionless (mesh print export). Basis: {@link UNIT_ZERO}: zero of an order-one scale factor (plan 041 P3, dimensionless class; the same value).
 * @internal
 */
export const PRINT_SCALE_FLOOR = UNIT_ZERO;

// ── NURBS for STEP and IGES ─────────────────────────────────────────────

/**
 * The parameter step of a finite-difference derivative or orientation probe; dimensionless (`io/brep/BrepGeometry`, `io/brep/StepNurbs`). Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const NURBS_DIFFERENCE_STEP = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * Weights within this share of each other make a NURBS polynomial; relative to a weight (the IGES writer, `io/brep/StepNurbs`). Basis: 32 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-14).
 * @internal
 */
export const NURBS_EQUAL_WEIGHT_REL = 32 * FLOAT64_EPSILON;

/**
 * Two knots, or two weights, closer than this are one; dimensionless (`step/StepBrepWriter`, `io/brep/StepNurbs`). Basis: 32 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-14).
 * @internal
 */
export const NURBS_COEFFICIENT_MATCH = 32 * FLOAT64_EPSILON;

/**
 * The finite-difference step of the derivatives of a point's inversion onto a B-spline surface, relative to the domain's span (`stepBrep`). Basis: as {@link RHINO_NEWTON_DIFF_STEP_REL}.
 * @internal
 */
export const STEP_INVERT_DIFF_REL = RHINO_NEWTON_DIFF_STEP_REL;

/**
 * How far a STEP file's own validation properties (volume, area, centroid; ADR-131 D7) may stand from what the built parts measure, relative to the property (a centroid's, to the parts' size). Format policy: the figures are the writer's own integrations, which are approximate (OpenCASCADE's default rule was off by about 1% on rational B-spline faces), so this bounds a misread part, not the writer's arithmetic. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const STEP_VALIDATION_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How thin a triangle of three boundary points of a STEP fallback face may be (its height over its longest side, in the face's `(u, v)`) and still be flipped with the triangle across its longest side (`shellFacets.flipBoundarySlivers`): a ring point that far or less off its neighbors' chord. Geometric: the chord's middle then lies on the boundary to the reader's tolerance (NIST STC 07's bores: 8e-6). Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const STEP_FALLBACK_SLIVER_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * The step, as a share of a STEP fallback triangle's `(u, v)` span, over which its surface's normal is read at its middle (`shellFacets.facingSurface`): a finite difference, fine enough that the normal is the one there, coarse enough to stay clear of the surface's rounding. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const STEP_FALLBACK_NORMAL_STEP_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How much of the cut ruled face's own on-surface tolerance (rule 21, `railSurfaceIncidenceRel`) an imported cylinder or cone face's edges may lie off its rails for the face to come in on them (ADR-134 S1, `buildFromImportIR`): a cut splits an edge at a new corner, which rule 21 holds to that tolerance; an edge on the surface only to a chord's sag (a B-spline edge fitted to a circle) would leave the corner off it. Half: room for the corner's own rounding. Fit.
 * @internal
 */
export const RAIL_EDGE_ON_SURFACE = 0.5;

/**
 * How near a folded flat patch's area, triangulated again from its outline, must come to the area of the triangles it replaces, relative to that area (`foldedTriangles`): the outline is the same points, so the two differ only by rounding summed over the patch's triangles. A larger gap means the outline missed or doubled a piece, and the patch is left as it was. Basis: the import's approximation, {@link APPROXIMATION_REL}.
 * @internal
 */
export const FOLD_PATCH_AREA_REL = APPROXIMATION_REL;

/**
 * How far a body's edges may lie off their faces'
 * surfaces (its vertices off their curves) when it is read for its own
 * facets alone, having been refused at ADR-126's cap: ten times that cap
 * (relative to the body's diagonal), near enough to place it for context
 * (a 3 cm Onshape part 18 µm off, ABC 00061847), and short of the
 * inversions that run to another part of a surface. Basis:
 * `decades(RESOLUTION_REL, 6)`.
 * @internal
 */
export const STEP_FACETED_CAP_REL = decades(RESOLUTION_REL, 6);

/**
 * How many of a curve's samples' local minima, nearest first, the search for a point's nearest place on an edge starts from (`brepShell` closestOnCurve), the nearest result kept. Fit: the turns a B-spline edge of a few spans makes back toward a point.
 * @internal
 */
export const SHELL_CURVE_SEEDS = 4;

/**
 * How many times finer the samples are that search takes again where it ends farther off than the fit tolerance (ABC 00062010: a B-spline whose parameter runs unevenly, 1.4 mm off between two samples where it passes within 2.5 µm). Format precision: a few samples per span of such a curve.
 * @internal
 */
export const SHELL_CURVE_REFINE = 16;

/**
 * Samples of a STEP curve's domain the search for its parameter nearest a point starts from (`stepTrimChains` paramNearest). Format precision: a few per knot span of the B-splines STEP writers emit.
 * @internal
 */
export const STEP_CURVE_SAMPLES = 128;

/**
 * Samples per knot span of a B-spline edge, at least, in its trim's samples (`stepTrimChains` trimSteps): a thread's helix of ten turns in forty spans steps a quarter turn or less. Format precision: a span of a STEP writer's B-spline turns a quarter of a circle at most.
 * @internal
 */
export const STEP_TRIM_SAMPLES_PER_SPAN = 4;

/**
 * The most an end piece of an edge's arc may stand off its vertex, as a fraction of the whole arc's reach from its start, and still be left out as a sliver when it lies within the fit tolerance but past the reader's own (`brepShell` withoutSlivers). ABC 0007 00074482 (file uncertainty 1e-17): a vertex 2e-7–1e-6 m past a knot, 1e-4–4e-4 of its 2 mm arc, kept as a piece of its own, crosses the edge beside it. NIST CTC 05: a 137° fillet arc whose second piece lies within its 0.037 in fit tolerance is about half the arc, and stays. Basis: a sliver is a hair; a piece of an arc is a fair fraction of it. Basis: `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const SHELL_SLIVER_PIECE_REL = decades(APPROXIMATION_REL, 4); // 1e-2

/**
 * The least mean thickness (twice its volume over its area) of a part the import builds closed, as a fraction of the import's largest part's diagonal: thinner, its faces enclose nothing at the kernel's linear tolerance and it is refused, not brought in as a solid a Boolean then finds no volume in (ABC 0007 00070390: a coil read past the tolerance cap as a 3 mm strip of facets 5 nm thick, in a 180 mm model). A real thin part is far above it (a 0.2 mm sheet in a meter-wide model: 2e-4). Basis: `APPROXIMATION_REL`, the kernel's linear tolerance.
 * @internal
 */
export const IMPORT_THIN_REL = APPROXIMATION_REL;

/**
 * How large an imported shell's volume summed on its viewport fill must be, as a share of the sum of its triangles' unsigned volumes about the same point, for the fill's sign to stand for the exact sign (`importShellMeasure`): the fill lies within its chord deviation of the faces, so its volume misses the exact one by a share of the unsigned sum far below this (NIST CTC 02, CTC 05, FTC 07, FTC 10: under 5e-4). A thin or nearly hollow shell, whose signed sum is a small share of the unsigned one, is measured exactly. Basis: `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const IMPORT_FILL_SIGN_SHARE = decades(APPROXIMATION_REL, 4); // 1e-2

// ── STL fitting (`io/stl/`) ─────────────────────────────────────────────

/**
 * The farthest a mesh file's repair may move a corner, as a fraction of the part's diagonal (`stlDamage`): past it the repair would reshape the part, not mend the file, and the read stays refused. It is also the widest gap read as a crack rather than an opening. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const MESH_REPAIR_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How far an STL vertex may lie from the surface fitted to its region, as a fraction of the mesh's diagonal, when the caller gives no tolerance (`stlRead`). A CAD exporter places every vertex on the face it tessellates and rounds it to single precision, so a vertex of a real cylinder lies on it to a few units of float32 rounding; a scan's or a sculpt's does not, and fits nothing. Basis: `APPROXIMATION_REL`, the kernel's linear tolerance.
 * @internal
 */
export const STL_FIT_REL = APPROXIMATION_REL;

/**
 * The least fit tolerance, in units of rounding of the largest coordinate (`stlRead`): a binary STL stores single precision (an ASCII one what its digits state), so a vertex is off its true point by up to half a unit in each coordinate, a little under one unit in all three. Format precision: four units, so the rounding never refuses a fit.
 * @internal
 */
export const STL_FLOAT32_ROUNDINGS = 4;

/**
 * The fit tolerance's floor for a mesh whose largest coordinate is `m` and whose numbers carry unit roundoff `roundoff` (`stlMesh.readStlCorners`: float32 for a binary file, what the digits state for an ASCII one): {@link STL_FLOAT32_ROUNDINGS} units of rounding there. Format precision.
 * @internal
 */
export const stlRoundingFloor = (m: number, roundoff: number): number => STL_FLOAT32_ROUNDINGS * 2 * stlRoundingError(m, roundoff);

/**
 * How far rounding may move a coordinate as large as `m`, for numbers that carry unit roundoff `roundoff`: half a unit in the last place, at most. Two corners of an STL file nearer than this cannot be told apart (`stlWeld`). Format precision.
 * @internal
 */
export const stlRoundingError = (m: number, roundoff: number): number => roundoff * m;

/**
 * The unit roundoff of an ASCII STL file whose numbers state at most `digits` significant digits (`stlMesh.readStlCorners`): half a unit in the last digit, relative to the least leading digit, but no coarser than float32 (what the reader assumed of every file before it read the digits) and no finer than a double. A file written by a program that prints its doubles in full carries a double's precision, and its corners are welded and fitted to that. Format precision.
 * @internal
 */
export const stlDigitsRoundoff = (digits: number): number =>
    Math.min(FLOAT32_UNIT_ROUNDOFF, Math.max(FLOAT64_EPSILON / 2, 10 ** (1 - digits) / 2));

/**
 * The fewest significant digits an ASCII STL file must print most of its numbers to, a fixed width, for the reader to take them as rounded there (`stlPrintedRoundoff`): six, C's `printf` default (OpenSCAD's ASCII export prints six). A file of numbers that fill a narrower width is taken as written by hand, its round numbers exact. Format precision.
 * @internal
 */
export const STL_PRINTED_DIGITS = 6;

/**
 * The unit roundoff of an ASCII STL file whose numbers fill a width of `digits` significant digits, at least {@link STL_PRINTED_DIGITS}, and whose largest coordinate is `big`: half a unit in that coordinate's last digit, relative to it, and never finer than float32. Its exporter rounded every corner there, which float32 does not bound: a wall of an OpenSCAD part stands off its plane by up to half a unit in the sixth digit. `stlRead` fits such a file at this roundoff where {@link stlDigitsRoundoff}'s leaves a piece as triangles. Format precision.
 * @internal
 */
export const stlPrintedRoundoff = (digits: number, big: number): number => {
    // The place of `big`'s leading digit, a power of ten.
    let lead = 1;
    while (lead * 10 <= big) lead *= 10;
    while (lead > big) lead /= 10;
    return Math.max(FLOAT32_UNIT_ROUNDOFF, (lead * 10 ** (1 - digits)) / 2 / big);
};

/**
 * How far apart two corners of an STL file may be and still be one vertex (`stlMesh.indexStl`), for a mesh whose largest coordinate is `m`, whose bounding-box diagonal is `size`, and whose numbers carry unit roundoff `roundoff`: {@link stlRoundingFloor} at the part's own size, but never less than the rounding at its place ({@link stlRoundingError}) nor more than the floor there. Near the origin that is the floor at the largest coordinate. A small part far from the origin is not flattened by a weld as wide as its distance makes the floor (two corners a unit of float32 apart there are as likely two points of a fine curve as one point rounded two ways, so they stay apart); but corners nearer than the rounding there are one, or a sliver the rounding laid flat lies folded on its neighbor. Format precision.
 * @internal
 */
export const stlWeld = (m: number, size: number, roundoff: number): number =>
    Math.min(stlRoundingFloor(m, roundoff), Math.max(stlRoundingFloor(size, roundoff), stlRoundingError(m, roundoff)));

/**
 * The most vertices a Levenberg–Marquardt fit reads (`stlFit`); a larger region is read at evenly spread vertices, and every vertex is then measured against the result. Not a tolerance: a cost bound.
 * @internal
 */
export const STL_FIT_SAMPLE_POINTS = 400;

/**
 * The most Levenberg–Marquardt steps one fit takes (`stlFit`). Not a tolerance: a cost bound; a fit from the closed-form estimate converges in a handful.
 * @internal
 */
export const STL_FIT_ITERATIONS = 60;

/**
 * The largest exponent of the Pólya algorithm's last Lp fit in a minimax (Chebyshev) surface fit (`stlMinimax`). The Lp fit's largest distance is within a factor n^(1/p) of the minimax one for n points: about 2% for 400 points at p = 256. Not a tolerance: how close to the limit the continuation goes.
 * @internal
 */
export const STL_MINIMAX_P = 256;

/**
 * The least cosine between a triangle's normal and the fitted surface's normal under it (`stlSegment`): a chord of a curved face leans from the surface by half the angle it spans, far less than 60°; a triangle across a crease leans more. Basis: a facet spans at most a sixth of a turn.
 * @internal
 */
export const STL_NORMAL_AGREEMENT = 0.5;

/**
 * The least cosine between the normals of two flat groups of an STL mesh for the edge between them to be read as a tessellated curve, not a corner (`stlSegment`): an exporter's coarse setting turns about 20° a facet, so 30° is gentle; a chamfer's 45° is a corner, and an octagonal prism stays eight planes. Basis: the coarsest tessellation a CAD exporter writes.
 * @internal
 */
export const STL_SMOOTH_COS = libm.cos(Math.PI / 6);

/**
 * How many fit tolerances off its region's surface a neighboring group of an STL mesh may stand and still be tried with the surface fitted again (`stlSegment`): a fit from a few groups drifts by a few tolerances across the region; a group on another surface stands off by far more. Not a tolerance on geometry: a bound on when refitting is worth its cost.
 * @internal
 */
export const STL_REFIT_REACH = 100;

/**
 * The share of its cost a Levenberg–Marquardt step of an STL surface fit must take off to go on (`stlFit`). Basis: the cost is squared, so a millionth of it is a thousandth of the residual's size, well past the digits a fit tolerance reads.
 * @internal
 */
export const STL_FIT_PROGRESS = APPROXIMATION_REL;

/**
 * How many times closer to its surface one reading of an STL seed's corners must lie (root mean square) to win over a reading with more triangles (`stlSegment`). Basis: a true surface fits a CAD tessellation to the file's float rounding, a wrong one only to the fit tolerance, two or more decades apart.
 * @internal
 */
export const STL_RESIDUAL_RATIO = 10;

/**
 * The share of the fit tolerance below which two readings' residuals are not told apart (`stlSegment`): both lie on their surfaces to the file's rounding. Basis: the float32 floor of the default tolerance is four roundings, and a hundredth of that is below one.
 * @internal
 */
export const STL_RESIDUAL_FLOOR = 0.01;

/**
 * How many times its long side's sag off a surface (plus the fit tolerance) an STL triangle must be wide for its normal to be held against that surface's (`stlSegment`); a narrower one is a sliver, held by its corners alone. Basis: the plane through three corners nearly in a line tilts by about the sag over the width, and at a quarter of that it is within the normal agreement's bound.
 * @internal
 */
export const STL_SLIVER_WIDTH = 4;

/**
 * How many times the fit tolerance an STL edge's points must stand off their chord for the edge to be read as a circle or an ellipse (`stlBrep`); nearer a line, a conic through them is ill-conditioned (an ellipse a hair wide and kilometers long) and the edge is a spline on its surfaces instead. Basis: the same margin as {@link STL_SLIVER_WIDTH}, past which the bend is the shape's and not the facets' noise.
 * @internal
 */
export const STL_CONIC_SAG = 4;

/**
 * The share of the fit tolerance an STL corner may stand off each of its surfaces when their crossing lies farther than the tolerance from the file's corner (`stlBrep`): where two of them meet at a tangent the crossing runs along the contact, and the corner stays at the point nearest the file's within this band of every surface. Basis: half, so that an edge's points on the crossing and its corner in the band stand within the tolerance of each other across the contact, as the STEP reader reads the trim at the fit tolerance.
 * @internal
 */
export const STL_CORNER_BAND = 0.5;

/**
 * How many times the reach of its own points a circle's radius or an ellipse's major axis may be for an STL edge to be read as it (`stlBrep`). Basis: past it the edge turns through under a hundredth of a radian, too little to tell a conic from any other gentle curve, and the spline on its surfaces is as exact.
 * @internal
 */
export const STL_CONIC_REACH = 100;

/**
 * How far an STL edge fitted as a spline may stand off its two surfaces, at most, relative to the mesh's diagonal (`stlBrep`); a farther one has its region go back to its facets. Fit: the STEP reader cuts each face's trim at the edge's corners on the face, and where two surfaces meet at a tangent (a fillet's torus on a floor) a spline this far off them runs wide of its own corners on the trim by more than the reader's fit tolerance, so the whole piece would come in as triangles (Thingi10K 102294: 0.024 mm off on a 212 mm part, its corner 0.041 mm off the trim against 0.036). Kept at its own value, apart from the import cap (`TOLERANCE_CAP_REL`), which a file's tolerances are held to. Basis: `decades(RESOLUTION_REL, 5)`.
 * @internal
 */
export const STL_EDGE_OFF_REL = decades(RESOLUTION_REL, 5); // 1e-4

/**
 * The most a triangle's side may stand off a fitted STL surface at its midpoint, as a share of its length (`stlSegment`): a reading that needs more has the side cut across more of the surface than a tessellation draws in one step. Basis: a chord spanning a quarter turn of a circle sags 0.207 of its length (`(1 − cos 45°) / (2 sin 45°)`); exporters' angle limits are well under a quarter turn.
 * @internal
 */
export const STL_CHORD_SAG_MAX = 0.2;

/**
 * The most a triangle's side may stand off the STL surface its region is grown on, at its midpoint, as a share of its length (`stlSegment`): the sag of a chord spanning the most two facets may turn and still be read as one curve (`STL_SMOOTH_COS`, 30°). A flat strip spanning more beside short chords, a bend of half their sum, passes the smooth test; read as round, it would bulge past the file (Thingi10K 44901: a 43 mm flat between 4° steps, 3.5 mm proud). Basis: a chord of angle θ sags `tan(θ/4) / 2` of its length.
 * @internal
 */
export const STL_FACET_SAG_MAX = libm.tan(Math.PI / 24) / 2;

/**
 * How many times the narrowest step round a tube the widest may be, among bands turned about one axis with a step wider than a facet turns (`STL_SMOOTH_COS`), for the bands to be read as one coarsely drawn torus or sphere (`stlSegment`): a tessellation divides a turn evenly, where a straight wall between two chamfers stands several steps wide among theirs (Thingi10K 122550: 68° between 22° and 22°). Basis: twice, so a tessellation whose last step is a remainder of half a step or more still passes.
 * @internal
 */
export const STL_STEP_SPREAD = 2;

/**
 * How near two fitted STL surfaces' axes must lie to be tried as one surface turned about one axis (`stlSegment`): the sine of the angle between them, and their offset as a share of the model's size. A screen only: the union is accepted by its fit to the tolerance. Basis: a cone fitted to one band of a torus drawn in rings tilts its axis by its few rows' rounding, well under a hundredth.
 * @internal
 */
export const STL_TURNED_AXIS_REL = 0.01;

/**
 * How far off a seed's points, as a share of the seed's size, a closed-form estimate of a surface may stand and still be refined (`stlSegment`): the estimate reads the triangles' normals, which lean from the surface by up to half a facet's turn, so the right kind lands within a few percent; the wrong kind stands off by a fair share of the seed. Not a tolerance on geometry: a bound on when refining is worth its cost.
 * @internal
 */
export const STL_ESTIMATE_REACH = 0.05;

/**
 * The step in an angle (radians) for a forward difference when the paper fit (`paperSurface`) refines a cone's axis and half angle by the Levenberg–Marquardt algorithm: a tenth of the step it takes in a length as a share of the patch's size, since an angle's effect on a point grows with the point's distance. Not a tolerance on geometry.
 * @internal
 */
export const PAPER_ANGLE_STEP = decades(APPROXIMATION_REL, -1); // 1e-7

/**
 * The share of the band an STL corner is aimed inside of (`stlBrep`): each step that brings a corner within {@link STL_CORNER_BAND} of its surfaces solves for the band on the surfaces' tangent planes, and aims this share inside its edge so that the surfaces' curvature over the step does not leave the corner a hair outside. Basis: a hundredth, far more than the curvature over a step of a tolerance's width on any surface the fitter accepts, and far less than the band.
 * @internal
 */
export const STL_BAND_MARGIN = 0.01;
