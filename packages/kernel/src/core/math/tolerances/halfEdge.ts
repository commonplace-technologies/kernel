/**
 * The named tolerances of the half-edge kernel, `packages/kernel/src/core/half-edge/`
 * (plan 041 P2).
 *
 * Each value equals, to the bit, the literal it replaced at its call
 * sites. Each says what it gates, its dimension, the files that read it,
 * and its basis: an alias of a basis quantum or a `TOLERANCES` entry, a
 * multiple of a quantum, or a stated reason it is not on the basis.
 * A value stated as `decades(q, k)` sits a whole number of decades from the
 * basis quantum `q`, to the bit of the literal it replaced, which its line
 * keeps as a trailing comment (`REFERENCE_SIZE` marks one in model units);
 * the decade is today's calibration, and moving it is P3. A value still
 * written as a literal is counted by the ratchet
 * (`eslint-rules/tolerance-literals.json`, `homes`), and its JSDoc says why
 * it is not on the basis.
 * Sites that match a basis quantum in value and meaning import it from
 * `./basis` directly.
 * A value whose JSDoc says "was …" has since been moved onto the basis
 * (plan 041 P3) and names the literal it replaced.
 * @module
 */

import { TOLERANCES } from '../KernelTolerances';
import { COORDINATE_ULPS } from '../ScaleRelativeTolerance';
import { ANGULAR_RESOLUTION, ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL, CENTRAL_DIFFERENCE_STEP, FLOAT64_EPSILON, PARAM_RESOLUTION, REFERENCE_SIZE, RESOLUTION_REL, UNIT_ZERO, decades } from './basis';

// ─── Aliases of TOLERANCES entries ───────────────────────────────────

/**
 * Default planarity band of the in-face and loop-planarity tests; length in
 * model units; `HalfEdgeMesh`, `PointLocation`, `MeshValidator`; the
 * `TOLERANCES.facePlanarity` entry, which names these defaults. Basis: the entry's (`TOLERANCES` states each entry against the basis).
 * @internal
 */
export const FACE_PLANARITY: number = TOLERANCES.facePlanarity;

/**
 * Band of a curved edge's parameter at each end inside which a point is the
 * end, not the interior (arc split clamp, arc crossing filter);
 * dimensionless; `HalfEdgeMesh`; the `TOLERANCES.curveSplitParamInset`
 * entry. Basis: the entry's (`TOLERANCES` states each entry against the basis).
 * @internal
 */
export const CURVE_END_PARAM_INSET: number = TOLERANCES.curveSplitParamInset;

/**
 * Start of a wall-depth probe off the face it leaves, as a fraction of the
 * model's scale; relative to a size; `DevelopedDiscBump`; the
 * `TOLERANCES.paneProbeNudgeRel` entry. Basis: the entry's (`TOLERANCES` states each entry against the basis).
 * @internal
 */
export const WALL_PROBE_NUDGE_REL: number = TOLERANCES.paneProbeNudgeRel;

// ─── Zero sentinels ──────────────────────────────────────────────────

/**
 * A distance, radius, perimeter or segment shorter than this is zero: a
 * sentinel that guards a division or refuses a degenerate construction,
 * kept absolute; length in model units; `CurvedSurfaceBuilders` (the
 * extrude distance, which the absolute drag seeds must clear),
 * `EdgeTessellation` (a centroid tie), `FilletCorner`, `MeshValidator`,
 * `VolumeClassifier`. Basis: `UNIT_ZERO * REFERENCE_SIZE`.
 * @internal
 */
export const ZERO_LENGTH = UNIT_ZERO * REFERENCE_SIZE; // 1e-12

/**
 * A radius, perimeter or segment shorter than this fraction of its
 * points' largest coordinate magnitude is zero: a sentinel that guards a
 * division or refuses a degenerate construction; relative to the
 * operands' coordinate magnitude (float noise in a length scales with
 * it); squared against a squared length where the site has one;
 * `HalfEdgeMesh` (`makeCircleEdge`'s radius, against its center; a
 * straight edge's division in `pointIsOnEdgeInterior`; a surface-trim
 * candidate's chord), `LoftTargets` (a loop's perimeter and segments, an
 * edge to split), `PointLocation` (a ruling of no length in the ruled
 * inverse), `Revolve` (`isDegenerateAxis`, read by `RevolveCompose`),
 * and `HalfEdgeMesh`'s vertex sort (a zero-length dart).
 * Basis: the coordinates' rounding, `COORDINATE_ULPS` ulps (as
 * `coordinateFloor`). It was {@link RESOLUTION_REL} (plan 041 P3), which
 * is far above the float noise it stands for: at a millimeter survey site
 * (4e9) it read a 1 mm revolve axis or loft profile as having no length.
 * Before that, `ZERO_LENGTH` 1e-12 in model units, `ZERO_LENGTH_SQ` 1e-12,
 * `DIVISION_ZERO_LENGTH_SQ` 1e-20 and `NEGLIGIBLE_LENGTH_SQ` 1e-18 on a
 * squared length.
 * @internal
 */
export const ZERO_LENGTH_REL = COORDINATE_ULPS * FLOAT64_EPSILON;

/**
 * A construction vector whose squared length is below this is zero;
 * squared length; `FilletCorner`. Basis: `UNIT_ZERO * REFERENCE_SIZE ** 2`.
 * @internal
 */
export const ZERO_LENGTH_SQ = UNIT_ZERO * REFERENCE_SIZE ** 2; // 1e-12

/**
 * Two `(u, v)` points whose squared parameter distance is below this are
 * one point; dimensionless; `HalfEdgeMesh`, `PointLocation`. Basis: `decades(PARAM_RESOLUTION ** 2, -2)`.
 * @internal
 */
export const UV_ZERO_SQ = decades(PARAM_RESOLUTION ** 2, -2); // 1e-20

/**
 * Length below which an arc frame's normal or Gram–Schmidt reference axis
 * has collapsed; dimensionless (unit vectors); `EdgeCurve`. Basis: 4 × FLOAT64_EPSILON, a rounding bound (plan 041 P3, rounding class; was 1e-15).
 * @internal
 */
export const ARC_FRAME_ZERO_LENGTH = 4 * FLOAT64_EPSILON;

/**
 * A frame inset below this fraction of the face's extent is zero
 * (`degenerateDistanceFloor`'s `rel`); relative to a size;
 * `CurvedSurfaceBuilders`. Basis: `decades(RESOLUTION_REL, -3)`.
 * @internal
 */
export const ZERO_INSET_REL = decades(RESOLUTION_REL, -3); // 1e-12

/**
 * A radius at or below this share of its center's magnitude is no arc:
 * the arc is skipped when it is tessellated for a raycast; relative to the
 * arc's center (`|center|`, the magnitude its samples' roundoff follows);
 * `RuledSurface`. Basis: {@link RESOLUTION_REL}: the center is exact
 * (plan 041 P3, absolute-length class; was 1e-9 in model units).
 * @internal
 */
export const ZERO_ARC_RADIUS_REL = RESOLUTION_REL;

/**
 * Floor of the operands' extent under the revolve coplanarity band, so the
 * band is not zero; length in model units; `RevolveOperands`. Basis: `RESOLUTION_REL * REFERENCE_SIZE`.
 * @internal
 */
export const REVOLVE_EXTENT_FLOOR = RESOLUTION_REL * REFERENCE_SIZE; // 1e-9

// ─── Area floors, relative to an extent squared ──────────────────────

/**
 * `|Newell| / L²` below which a face's normal is degenerate (the `rel` of a
 * `DegenerateAreaCalibration`, or the same test written out); relative to a
 * size squared; `VolumeClassifier`, `SubRegionExtrude`. Basis: `UNIT_ZERO`.
 * @internal
 */
export const FACE_NORMAL_AREA_REL = UNIT_ZERO; // 1e-12

/**
 * `|Newell| / L²` below which a cycle's normal is degenerate
 * (`MeshGLConverter.cycleNormal`'s calibration); relative to a size
 * squared; `MeshGLConverter`. Basis: `decades(RESOLUTION_REL, -1)`.
 * @internal
 */
export const CYCLE_NORMAL_AREA_REL = decades(RESOLUTION_REL, -1); // 1e-10

/**
 * `|Newell| / L²` below which `computePathNormal` returns the
 * un-normalized vector (its calibration); relative to a size squared;
 * `FaceDetection`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const PATH_NORMAL_AREA_REL = APPROXIMATION_REL; // 1e-6

/**
 * A Gauss–Legendre panel of a curved edge follows the curve when its sum of
 * the curve's derivative lands on the panel's far end to within this
 * fraction of the panel's length; past it the panel is halved; relative to
 * a length; `FaceArea`. Basis: {@link APPROXIMATION_REL}, the same value:
 * well above the derivative's own error (its one-sided difference at an
 * edge's ends), well below a corner the panel steps over (a fuzz hunt
 * find, December 2026: 6e-4).
 * @internal
 */
export const EDGE_PANEL_CLOSURE_REL = APPROXIMATION_REL;

/**
 * Twice-area (or a grid cell's area) below this fraction of the extent
 * squared bounds nothing: a split that makes such a region is refused;
 * relative to a size squared; `FaceRegion`, `MeshGLConverter`. Basis: {@link RESOLUTION_REL}, the same value: resolution across the extent: a region of resolution width over the whole extent (plan 041 P3, relative-band class).
 * @internal
 */
export const SLIVER_AREA_REL = RESOLUTION_REL;

/**
 * The pre-ADR-083 absolute floor on a loop's `|Newell|²`; length to the
 * fourth power (an area squared); `FaceDetection`. Basis: `decades(RESOLUTION_REL, -1) * REFERENCE_SIZE ** 4`.
 * @internal
 */
export const LEGACY_LOOP_AREA_FLOOR_SQ = decades(RESOLUTION_REL, -1) * REFERENCE_SIZE ** 4; // 1e-10

/**
 * The pre-ADR-083 absolute `|Newell|²` floor of `computePathNormal`; length
 * to the fourth power (an area squared); `FaceDetection`. Basis: `UNIT_ZERO * REFERENCE_SIZE ** 4`.
 * @internal
 */
export const LEGACY_PATH_NORMAL_FLOOR_SQ = UNIT_ZERO * REFERENCE_SIZE ** 4; // 1e-12

// ─── Directions ──────────────────────────────────────────────────────

/**
 * How far from 1 a `computePathNormal` result's squared length may sit and
 * still read as a unit normal; dimensionless; `FaceDetection`,
 * `NonManifoldSanitizer`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const UNIT_NORMAL_LENGTH_SQ_BAND = APPROXIMATION_REL; // 1e-6

/**
 * `|n · d|` below which direction `d` lies in the plane of unit normal `n`;
 * dimensionless; `NonManifoldSanitizer`, `RevolveOperands`. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const DIRECTION_IN_PLANE_DOT = ANGULAR_RESOLUTION;

/**
 * Denominator of a two-line intersection below which the lines are
 * parallel; dimensionless (unit directions); `CurvedSurfaceBuilders`,
 * `FilletCorner`. Basis: {@link ANGULAR_RESOLUTION_SQ}: the denominator is `1 − (a·b)²`, a squared sine (plan 041 P3, dimensionless class; was 1e-10).
 * @internal
 */
export const LINE_PARALLEL_DENOM = ANGULAR_RESOLUTION_SQ;

/**
 * `|a × b|²` of two unit darts above which they span a plane (the open-fan
 * sort's span and gap axis); dimensionless; `HalfEdgeMesh`. Basis: (1000 × {@link ANGULAR_RESOLUTION})², a sine of 1e-3 squared: a conditioning gate, as a near-parallel pair gives an unstable span axis (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const SPANNING_SIN_SQ = (1000 * ANGULAR_RESOLUTION) ** 2;

/**
 * `|a × b|²` of two unit chord directions above which the pair adds to the
 * fan's face normal; dimensionless; `HalfEdgeMesh`. Basis: {@link ANGULAR_RESOLUTION_SQ}: a squared sine of unit directions (plan 041 P3, dimensionless class; was 1e-10).
 * @internal
 */
export const CHORD_PAIR_SIN_SQ = ANGULAR_RESOLUTION_SQ;

/**
 * `1 − cos θ` of two pieces' left normals below which a chain corner is
 * tangent; dimensionless; `EdgeChainOffset`. Basis: {@link ANGULAR_RESOLUTION_SQ}: `1 − cos θ ≈ θ²/2`, so the gap is of the order of a squared angle (plan 041 P3, dimensionless class; was 1e-10).
 * @internal
 */
export const CHAIN_TANGENT_DOT_GAP = ANGULAR_RESOLUTION_SQ;

/**
 * A component of a unit normal above this is clearly not zero, and fixes
 * the normal's sign; dimensionless; the polyhedral composer. Basis: 1000 × {@link ANGULAR_RESOLUTION}: any value well above noise and below 1/√3 (a unit normal's largest component is at least that) serves (plan 041 P3, class 7 D4; the same value).
 * @internal
 */
export const NORMAL_LEAD_COMPONENT = 1000 * ANGULAR_RESOLUTION;

/**
 * Largest off-axis component of a frame axis that still counts as square to
 * the model axes; dimensionless; the polyhedral composer. Basis: `2 ** 12 * FLOAT64_EPSILON`.
 * @internal
 */
export const SQUARE_TO_AXES_TOLERANCE = 2 ** 12 * FLOAT64_EPSILON; // 2 ** -40

// ─── Relative bands ──────────────────────────────────────────────────

/**
 * Agreement demanded of the post-relocation check of a closed band's seam,
 * as a fraction of the wall's scale; relative to a size;
 * `ClosedBandSeamRelocation`. Basis: `2 ** 22 * FLOAT64_EPSILON`.
 * @internal
 */
export const SEAM_RELOCATION_VERIFY_REL = 2 ** 22 * FLOAT64_EPSILON; // 2 ** -30

/**
 * A miss between two offset pieces below this fraction of the radius
 * squared is a touch; relative to a size squared; `EdgeChainOffset`.
 * Basis: `RESOLUTION_REL`.
 * @internal
 */
export const CHAIN_TOUCH_REL = RESOLUTION_REL; // 1e-9

/**
 * Chord sag a curve is tessellated at, as a fraction of the curve's own
 * size (an arc's radius, an ellipse's major radius, half the box diagonal
 * of a freeform curve's points; a surface's `scaleFor`); relative to a
 * size; `RenderDeviation` (`renderDeviationFor`, `deviationOf`). About 71
 * chords per full circle at every scale (`2·acos(1 − 1e-3)` ≈ 5.1° each),
 * so a model and its copy scaled by any factor tessellate alike. Replaced
 * the absolute 0.005 (`DEFAULT_RENDER_DEVIATION`, deleted), which drew a
 * 1 mm hole as a square and cut a 1 km circle into 996 chords. Decided 2026-10-21 (1e-3 in place of 5e-3). Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const RENDER_DEVIATION_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How far a Boolean result's enclosed volume may stand outside the bounds
 * its operands set (a union holds at least the larger, at most their sum;
 * an intersection at most the smaller; a difference at most the first and
 * at least the first less the second), as a fraction of the operands'
 * total volume; relative
 * to a size; `ExactBoolean` (validate). The BSP fallback's curved re-fit
 * is held to it as a fraction of the result's own volume (`MeshBoolean`).
 * Basis:
 * 10 × {@link RENDER_DEVIATION_REL}: each volume is measured on the
 * composer's triangles, whose chords sag by `RENDER_DEVIATION_REL` of each
 * curve's size, so their volumes differ by about that fraction of the
 * curved part; ten times leaves room for that and catches a shell turned
 * the wrong way (a void counted as material: twice the void).
 * @internal
 */
export const BOOLEAN_VOLUME_BOUND_REL = 10 * RENDER_DEVIATION_REL;

/**
 * The BSP Boolean's band is never finer than this times the largest
 * coordinate magnitude of its operands (ADR-133 D6): 64 units in the last
 * place of that coordinate, the margin `BspTree`'s `DOT_ROUNDING_REL`
 * gives a plane distance. A point a plane cut computes carries a few ulps
 * of its coordinates' rounding, and a band under that reads it off its own
 * plane. Relative to a coordinate. MeshBoolean (`BooleanScale`). Basis:
 * 64 × FLOAT64_EPSILON, a rounding bound.
 * @internal
 */
export const BOOLEAN_BAND_COORDINATE_REL = 64 * FLOAT64_EPSILON;

/**
 * How far a closed result's vector area (`∮ n dA`, zero when every face
 * faces out) may stand from zero, as a fraction of its area; relative to
 * a size; `ExactBoolean` (validate). Basis: {@link RENDER_DEVIATION_REL}
 * / 10: each face's vector area is integrated on its own surface, to
 * rounding on a flat or rail face and to about 3e-6 of the area on a
 * patch face's trimmed cells (a sphere through a box); a face turned over
 * adds twice its own area, so one under 5e-5 of the whole is not seen.
 * @internal
 */
export const VECTOR_AREA_CLOSURE_REL = RENDER_DEVIATION_REL / 10;

/**
 * Sagitta a chord edge of a trimmed face may stand off its surface, as a
 * fraction of the surface's scale (validator rule 21); relative to a size;
 * `FaceBounds`, `TrimmedPatch`, `TrimmedRail`. Basis: 2 × {@link RENDER_DEVIATION_REL} (plan 041 P3, class 7 D3; the same value, 2e-3): a trimmed face's chord edges sag by `RENDER_DEVIATION_REL` of their own size, which is at most the surface's scale, so the band holds at every scale with a factor of two to spare; validator rule 21 depends on it, and on `APPROXIMATION_REL` rule 21 would refuse the trimmed faces it accepts today.
 * @internal
 */
export const TRIM_EDGE_SAG_REL = 2 * RENDER_DEVIATION_REL;

/**
 * How far a grid face's surface point at a rim crossing may lie off the
 * edge, as a fraction of the rim segment it splits, and still be taken as
 * the rim's point (so two faces of one surface mint the same point);
 * relative to a size; `TrimmedPatch` (`splitGridRim`). Basis:
 * {@link APPROXIMATION_REL}.
 * @internal
 */
export const RIM_CROSSING_ON_REL = APPROXIMATION_REL;

/**
 * How far a rim may wander off one parameter line, as a fraction of its
 * run along it, and still be put exactly on it (`straightenIsoEdges`); and
 * how far a ring point may lie off a cell line its neighbor is on, as a
 * fraction of the finest cell (`onNeighborLine`); dimensionless;
 * `IsoEdgeStraighten`. Basis: {@link RENDER_DEVIATION_REL} / 10: a bow a
 * tenth of a chord's sag is below what the fill resolves, so in `(u, v)` it
 * is rounding, not shape (NIST CTC 02 AP242: a rim read back 3.5e-6 off
 * `u = 0` over a run of 0.064, and the face folded; FTC 10 AP242: a
 * crossing read back 1.1e-6 past its line, and the ring doubled back).
 * @internal
 */
export const ISO_EDGE_WANDER_REL = RENDER_DEVIATION_REL / 10;

/**
 * The most a grid face's render cell may sag one way, as a fraction of its
 * width the other way (`gridCellCounts`' `aspect`; `TrimmedPatch`). A
 * triangle with its corners on the surface leans off it by about its sag
 * over its width, and its area grows by about half that lean squared.
 * Basis: 1/20 holds the lean under 3° and the area under about 1e-3 of
 * the face, the order of the render chord's own shortfall
 * ({@link RENDER_DEVIATION_REL}); measured on ABC 0007 00077468 (a helical
 * flank 0.14 mm wide on a 40 mm face): 1/10 left one face 0.8% over, 1/20
 * brought the part to 0.08% under, 1/50 changed it by 2e-5.
 * @internal
 */
export const RENDER_CELL_ASPECT = 1 / 20;

/**
 * How near an edge must pass its own rim samples, as a fraction of the
 * segment between them, for its parameters to be read off them; relative
 * to a size; `TrimmedPatch`. Basis: {@link RENDER_DEVIATION_REL}, the
 * order of a chord's sag (a sample off the edge by more is not the edge's).
 * @internal
 */
export const RIM_SAMPLE_ON_REL = RENDER_DEVIATION_REL;

/**
 * How near its cell line, in the unit domain, an edge's rim crossing is
 * solved; dimensionless; `TrimmedPatch`. Basis: {@link UNIT_ZERO}.
 * @internal
 */
export const RIM_CROSSING_UV = UNIT_ZERO;

/**
 * How finely the parameter of a point on an edge is bracketed, as a
 * fraction of the edge's parameter range; dimensionless; `TrimmedPatch`.
 * Basis: {@link PARAM_RESOLUTION}.
 * @internal
 */
export const RIM_PARAM_RESOLUTION = PARAM_RESOLUTION;

/**
 * Distance off the host surface, as a fraction of the host's extent, past
 * which a surface trim is not emitted; relative to a size; `HalfEdgeMesh`.
 * Basis: {@link RENDER_DEVIATION_REL} (plan 041 P3, class 7 D3; the same value, 1e-3): a plausibility band that tells a chord on this host from one on another face (a far end makes the UV inversion meaningless), not a fit band; the trims it keeps are the ones validator rule 21 checks against `TRIM_EDGE_SAG_REL`, so it is held at the order of the chords' sag.
 * @internal
 */
export const TRIM_ON_SURFACE_REL = RENDER_DEVIATION_REL;

/**
 * A largest safe frame inset above this fraction of the face's extent is
 * worth reporting in the warning; relative to a size;
 * `CurvedSurfaceBuilders`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const INSET_HINT_REL = APPROXIMATION_REL; // 1e-6

/**
 * Relative tolerance of a host patch's line ruling, a fraction of the host's
 * corner extent; relative to a size; `HostPatch`. Basis: `decades(RESOLUTION_REL, 1)`.
 * @internal
 */
export const HOST_PATCH_LINE_REL = decades(RESOLUTION_REL, 1); // 1e-8

/**
 * Validator rule 8e's broad-phase box pad, as a fraction of the face's
 * extent; relative to a size; `MeshValidator`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const LOOP_BOX_PAD_REL = APPROXIMATION_REL; // 1e-6

/**
 * Validator rule 7c's agreement of a ruled face's rail scale ratios;
 * dimensionless; `RulingClassifier.spanRatiosAgree` (widened there to
 * what rounding can move a ratio of short spans). Basis: 10 × {@link APPROXIMATION_REL}: each ratio is of two fitted rail lengths, so they agree to the fit band (plan 041 P3, class 7 D3; the same value, 1e-5).
 * @internal
 */
export const RULED_SCALE_RATIO_TOLERANCE = 10 * APPROXIMATION_REL;

/**
 * Inward nudge of a feasibility ray's origin off the face it starts on, as
 * a fraction of the footprint; relative to a size; `OffsetPlan`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const RAY_ORIGIN_NUDGE_REL = APPROXIMATION_REL; // 1e-6

/**
 * Floor of a sub-region window's inward ray nudge, as a fraction of the
 * window's extent; relative to a size; `SubRegionReach`. Basis: `decades(APPROXIMATION_REL, -1)`.
 * @internal
 */
export const WINDOW_RAY_NUDGE_REL = decades(APPROXIMATION_REL, -1); // 1e-7

/**
 * The closing-point dedupe band of a face's plane-frame loop, as a fraction
 * of the operand's extent (`degenerateDistanceFloor`'s `rel`); relative to
 * a size; `PointLocation`. Basis: `decades(RESOLUTION_REL, -1)`.
 * @internal
 */
export const CLOSING_POINT_REL = decades(RESOLUTION_REL, -1); // 1e-10

/**
 * Coplanarity band of a revolve's profile and axis, as a fraction of the
 * operands' extent; relative to a size; `RevolveOperands`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const REVOLVE_PLANE_REL = APPROXIMATION_REL; // 1e-6

/**
 * Two sweep-path stations closer than this fraction of the path's extent
 * are coincident; relative to a size; `Sweep`. Basis: {@link APPROXIMATION_REL}, the same value: path stations are samples, so they coincide to the approximation band (plan 041 P3, relative-band class).
 * @internal
 */
export const PATH_STATION_COINCIDENT_REL = APPROXIMATION_REL;

/**
 * Shortest in-plane first step of a sampled curved profile that can seed
 * its basis, as a fraction of the profile's extent; relative to a size;
 * `SweepExact`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const PROFILE_FIRST_STEP_REL = APPROXIMATION_REL; // 1e-6

/**
 * Raycast tessellation deviation of an arc, as a fraction of its radius;
 * relative to a size; `PlanarFaceRaycast`. Basis: 100 × {@link APPROXIMATION_REL}: a chord of the arc, a sampled fit (plan 041 P3, class 7 D3; the same value, 1e-4).
 * @internal
 */
export const ARC_RAYCAST_DEVIATION_REL = 100 * APPROXIMATION_REL;

// ─── Absolute lengths ────────────────────────────────────────────────

/**
 * Default world-space tolerance of a cutter; length in model units;
 * `Cutter`. Not on the basis: the fallback of a cutter whose weld follows `ToleranceContext.linear` (decision 2026-10-17).
 * @internal
 */
export const CUTTER_DEFAULT_TOLERANCE = 1e-4;

/**
 * Floor of an arc's raycast deviation budget, so a zero budget cannot
 * subdivide without bound; length in model units; `PlanarFaceRaycast`.
 * Basis: `RESOLUTION_REL * REFERENCE_SIZE`.
 * @internal
 */
export const ARC_RAYCAST_DEVIATION_FLOOR = RESOLUTION_REL * REFERENCE_SIZE; // 1e-9

/**
 * The pre-ADR-083 floor of the containment chord deviation; length in
 * model units; `PointLocation`. Basis: `decades(APPROXIMATION_REL, 1) * REFERENCE_SIZE`.
 * @internal
 */
export const LEGACY_CHORD_DEVIATION_FLOOR = decades(APPROXIMATION_REL, 1) * REFERENCE_SIZE; // 1e-5

/**
 * Seed distance of a drag-start extrude that a loft or revolve later moves
 * to its target; not compared to anything, it only clears the extrude's
 * zero sentinel; length in model units; `Loft`, `Revolve`. Basis: `RESOLUTION_REL * REFERENCE_SIZE`.
 * @internal
 */
export const EXTRUDE_SEED_DISTANCE = RESOLUTION_REL * REFERENCE_SIZE; // 1e-9

/**
 * Two fillet edge lines whose closest points are farther apart than this do
 * not meet, so no fillet is built; relative to the two edges' extent (the
 * longer edge's length), the size of the fillet's other bands;
 * `FilletCorner`. Basis: 1000 × {@link APPROXIMATION_REL}, kept at its
 * unit-size value, so lines a user can fillet at unit size are unchanged;
 * a millimeter model no longer joins lines a large share of its size
 * apart, and a kilometer model joins lines that meet to rounding (plan 041
 * P3, class 7 D2; was 1e-3 in model units).
 * @internal
 */
export const FILLET_LINES_MEET_REL = 1000 * APPROXIMATION_REL;

/**
 * Smallest fillet radius built, as a multiple of the model's weld;
 * dimensionless: relative to `toleranceContext.linear`, read through
 * `toleranceContext.linearTimes`; `FilletCorner`. Basis: the user layer's
 * `linear` (plan 041 P3, class 7 D1, decision 2026-10-21 "Follow
 * tolerance"; was 1e-6 in model units, the same at the default `linear`
 * of 1e-6).
 * @internal
 */
export const FILLET_MIN_RADIUS_LINEAR = 1;

/**
 * Slack of a fillet's setback against the length of leg available;
 * relative to the two edges' extent (the longer edge's length);
 * `FilletCorner`. Basis: {@link APPROXIMATION_REL}: the setback comes from a
 * computed corner and angle, and it must stay inside
 * {@link FILLET_VERTEX_MATCH_REL} so a tangent point that overshoots the leg
 * by the slack still snaps onto the edge's far end (plan 041 P3,
 * absolute-length class; was 1e-6 in model units).
 * @internal
 */
export const FILLET_SETBACK_SLACK_REL = APPROXIMATION_REL;

/**
 * Match radius of a fillet's existing vertex on an edge or at its corner: a
 * tangent point this close to an edge's end reuses it instead of leaving a
 * sliver stub; relative to the two edges' extent (the longer edge's
 * length); `FilletCorner`. Basis: 100 × {@link APPROXIMATION_REL}, a sliver
 * policy kept at its unit-size value, so what a user can fillet on a model
 * of unit size does not change (plan 041 P3, absolute-length class; was
 * 1e-4 in model units).
 * @internal
 */
export const FILLET_VERTEX_MATCH_REL = 100 * APPROXIMATION_REL;

/**
 * Floor of a sweep path's finite-difference step; length in model units;
 * `Sweep`. Basis: `decades(APPROXIMATION_REL, -1) * REFERENCE_SIZE`.
 * @internal
 */
export const PATH_DIFF_STEP_FLOOR = decades(APPROXIMATION_REL, -1) * REFERENCE_SIZE; // 1e-7

/**
 * A sweep path's finite-difference step, as a fraction of its total
 * length; relative to a size; `Sweep`. Kept (plan 041 P3, class 7 D3): a difference step on a sampled function, not a tolerance (the class-3 kind); the result does not depend on it beyond the step's own error. Basis: `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const PATH_DIFF_STEP_REL = decades(APPROXIMATION_REL, 2); // 1e-4

// ─── Angles and parameters ───────────────────────────────────────────

/**
 * A fillet corner angle within this of 0 or π, or a fillet arc sweep below
 * it, is degenerate; angle in radians; `FilletCorner`. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const FILLET_MIN_ANGLE = ANGULAR_RESOLUTION;

/**
 * Angle off an arc's ends within which an imprinted arc is the curve
 * itself; angle in radians; `Imprint`. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const ARC_END_ANGLE_HAIR = ANGULAR_RESOLUTION;

/**
 * Floor of the grain propagation's misalignment threshold; angle in
 * radians; `PropagateGrain`. Basis: {@link ANGULAR_RESOLUTION}, the same value (plan 041 P3, dimensionless class).
 * @internal
 */
export const GRAIN_MIN_MISALIGNMENT = ANGULAR_RESOLUTION;

/**
 * Smallest revolve sweep accepted; angle in degrees (none of the listed
 * dimensions); `RevolveCompose`. Kept as dimensionless policy (plan 041 P3, class 7 D4): the least sweep the user may revolve, stated in degrees (0.001°); no size enters it.
 * @internal
 */
export const MIN_REVOLVE_DEGREES = 1e-3;

/**
 * Agreement of a vertex's angle-derived arc parameter with the solver's,
 * past which the solver's is kept; dimensionless; `HalfEdgeMesh`. Kept as dimensionless policy (plan 041 P3, class 7 D4): a sanity gate between two computations of one normalized parameter, coarse on purpose; no size enters it. Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const ARC_PARAM_AGREEMENT = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * Margin of a straight edge's normalized parameter that excludes its ends
 * from its interior; dimensionless; `HalfEdgeMesh`. Kept as dimensionless policy (plan 041 P3, class 7 D4): a share of the edge's normalized parameter, so it is relative to the edge's length by construction. Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const EDGE_INTERIOR_PARAM_MARGIN = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * Strict-interior margin of a patch's `(u, v)` parameters; dimensionless;
 * `PointLocation`. Basis: `decades(PARAM_RESOLUTION, 3)`.
 * @internal
 */
export const PATCH_INTERIOR_UV_MARGIN = decades(PARAM_RESOLUTION, 3); // 1e-6

/**
 * Central-difference step in a ruled surface's parameters; dimensionless;
 * `RuledSurface`. Basis: `decades(PARAM_RESOLUTION, 5)`.
 * @internal
 */
export const RULED_DIFF_STEP = decades(PARAM_RESOLUTION, 5); // 1e-4

/**
 * Finite-difference step in a rail's own parameter, a power of two so
 * `t ± h` is exact; dimensionless; `FaceArea`. Basis:
 * {@link CENTRAL_DIFFERENCE_STEP}, the same value (plan 041 P3,
 * finite-difference class).
 * @internal
 */
export const RAIL_DIFF_STEP = CENTRAL_DIFFERENCE_STEP;

/**
 * Step of a lifted rail's second differences, a power of two;
 * dimensionless; `LiftedRailArea`. Basis: `2 ** 8 * CENTRAL_DIFFERENCE_STEP`.
 * @internal
 */
export const RAIL_SECOND_DIFF_STEP = 2 ** 8 * CENTRAL_DIFFERENCE_STEP; // 2 ** -9

// ─── Float32 rounding ────────────────────────────────────────────────


// ─── Render deviation (decision 2026-10-21, "Relative 1e-3") ────

/**
 * The viewport's model-size cap on the render deviation, in multiples of
 * the context's `linear` (1e-6 × the model diagonal, so the cap is 1e-3 ×
 * the diagonal); dimensionless; `RenderDeviation`
 * (`displayDeviationFor`). The viewport draws a curve at the finer of its
 * own sag and this cap (study option C); the kernel never reads it, so a
 * Boolean's result does not depend on unrelated geometry.
 * @internal
 */
export const DISPLAY_DEVIATION_LINEAR_MULTIPLE = 1000;

/**
 * The composer's position weld (`halfEdgeToMeshGL`'s quantization), as a
 * fraction of the model's size, for a model under one unit across; at one
 * unit and above it stays the absolute 1e-6 (≈1 µm) it was. Relative
 * below one unit because each curve is now cut at its own size (decision
 *  2026-10-21): a millimeter torus's samples are microns apart, and
 * an absolute micron weld fused them. Relative to a size; `MeshGLConverter`. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const COMPOSER_WELD_REL = APPROXIMATION_REL; // 1e-6

/**
 * The largest tolerance an imported edge or vertex may carry, as a share
 * of its body's bounding-box diagonal (ADR-126 D2). A gap over the cap is
 * a hole and is reported as one. Basis: three times `decades(RESOLUTION_REL, 5)`: it bounds what
 * import may accept, about five orders above resolution. The ADR proposed
 * 1e-4; public STEP parts that OpenCASCADE reads whole carry gaps up to
 * 2.4e-4 (ABC 0007 00077139: a vertex 18 µm off its B-spline in a part
 * 76 mm across; ABC 00066021's Plug: edges 0.7 µm off their cylinder in a
 * part 3.5 mm across), so the cap stands a little above them.
 * Relative to a size; `EntityTolerance.ts`.
 * @internal
 */
export const TOLERANCE_CAP_REL = 3 * decades(RESOLUTION_REL, 5); // 3e-4

/**
 * The largest gap a glued seam may state, as a share of its model's
 * bounding-box diagonal (ADR-308). Not a coincidence tolerance: a glued
 * seam's gap is the stated fit of a paper model (4 mm on a 200 mm scan is
 * 0.02), and the cap only keeps a broken writer from stating a gap the
 * size of the model. Basis: `decades(APPROXIMATION_REL, 5)`, a tenth of
 * the model. Relative to a size; `GluedSeamRule.ts`.
 * @internal
 */
export const GLUED_GAP_CAP_REL = decades(APPROXIMATION_REL, 5); // 0.1

/**
 * The sine of the angle between two faces' unit normals below which their
 * cross product is not trusted as the direction of the curve they meet
 * along (a near-tangent crossing); `ToleranceTighten.nodeTrim` reads the
 * chord through the neighboring nodes there instead. A ratio of unit
 * vectors, so dimensionless (about 0.06°). Basis: `decades(ANGULAR_RESOLUTION, 3)`.
 * @internal
 */
export const NORMALS_CROSS_TANGENT_MIN = decades(ANGULAR_RESOLUTION, 3); // 1e-3

/**
 * Rule 36c's hash cell on a unit normal's components
 * (`CoincidentFaces.coplanarCandidates`): faces filed in one cell are
 * compared, and a value within a quarter cell of a side is also looked up
 * in the next. Only groups candidates (every pair is then read in full),
 * so it needs to be far wider than two coplanar faces' normals differ and
 * narrow enough to keep unrelated planes apart. Dimensionless. Basis: `decades(ANGULAR_RESOLUTION, 3)`.
 * @internal
 */
export const COPLANAR_DIRECTION_CELL = decades(ANGULAR_RESOLUTION, 3); // 1e-3

/**
 * Spread of a trim's `u` or `v` controls, relative to the patch's domain,
 * under which the trim runs along a parameter line of the patch
 * (`IsoEdgeTighten`: an imported rim taken as the patch's own iso-line
 * Bézier before a carve). Dimensionless. Basis: `decades(PARAM_RESOLUTION, 2)`.
 * @internal
 */
export const ISO_SPREAD_REL = decades(PARAM_RESOLUTION, 2); // 1e-7

/**
 * Gap in a rail pair's `u` under which the two ends of a straight edge
 * lie on one ruling (`SeamAcrossFace`: a seam along a ruling of a curved
 * rail face is imprinted like a seam across a flat face). Dimensionless,
 * a share of the rail parameter. Basis: `decades(PARAM_RESOLUTION, 2)`.
 * @internal
 */
export const ON_ONE_RULING_PARAM = decades(PARAM_RESOLUTION, 2); // 1e-7

/**
 * Angle (rad, as the sine between a direction and a plane) under which a
 * freeform face's shift direction is taken to lie in the plane of a flat
 * neighbor (`FreeformShift.shiftDirection`): the facing direction is read
 * off a densified outline, so on an imported part it misses a wall the
 * face meets square by noise (1.4e-4 on ABC-like notched domes), and a
 * swept wall that nearly lies on its neighbor leaves a sliver wedge and
 * an ill-conditioned corner. Dimensionless. Basis: `decades(ANGULAR_RESOLUTION, 3)`.
 * @internal
 */
export const SHIFT_WALL_PLANE_ANGLE = decades(ANGULAR_RESOLUTION, 3); // 1e-3

/**
 * How far, radians, a freeform face's push may be turned from the normal
 * of its outline to run along the curved walls beside it
 * (`StraightWallDirection`): the lean a thread's side gets from an outline
 * that stops partway round a turn (1.05° on ABC 0007 00071608). Above it
 * the face is taken to lean from its walls by design, and is pushed the way
 * it faces. About 6°. Basis: `decades(ANGULAR_RESOLUTION, 5)`.
 * @internal
 */
export const STRAIGHT_WALL_LEAN = decades(ANGULAR_RESOLUTION, 5); // 0.1

/**
 * Share of a face's area, seen along its shift, that may face against the
 * rest before the face is taken to fold back over itself
 * (`FreeformShift.foldsAlong`: the solid its shift sweeps would overlap
 * itself). Read off the face's fill, whose slivers at a tangent rim lean
 * either way by up to about 4e-5 of the area on ABC trimmed patches.
 * Dimensionless. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const SHIFT_FOLD_AREA_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * How far inside each, as a share of its length and in barycentric terms,
 * an edge of a fill triangle of a face a shift made must pass through a
 * fill triangle of a face it kept to be read as running through it
 * (`ShiftedFaceCrossing.shiftedFaceCrossing`). Two faces' fills along an
 * edge they share differ by their chords; the margin keeps a wall's fill
 * meeting its neighbor's along that edge from reading as a crossing.
 * Dimensionless. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const SHIFT_CROSSING_MARGIN = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * ADR-110 D2 — two faces tangent along an edge (a box's side and the wall
 * of a cylinder inscribed in it) leave it at one angle; each is read
 * again this fraction of the edge's length either side of the edge,
 * where the curved one has turned away (`RadialAngles.memberAngles`). A
 * wall of radius `R` turns by `step / R`: `1e-3` of a 2-long ruling on a
 * unit cylinder is `2e-3` rad, far past `TOLERANCES.radialAngleTie`.
 * Dimensionless. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const RADIAL_TANGENT_PROBE_REL = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * ADR-110 D2 — a face taking a use of an edge passes through another face
 * on it when, read at points along the edge, the angle from that face to
 * it changes sign by more than this (`RadialAngles.crossesAlongEdge`).
 * Looser than `TOLERANCES.radialAngleTie` because a curved face's angle is
 * read off its surface normal at several points. Faces tangent along the
 * whole edge (a cylinder inscribed in a box) read below `1e-12`; the
 * twisted skin of the fuzz case that found this reads `+0.45` to `−1.07`.
 * Radians. Basis: `ANGULAR_RESOLUTION`.
 * @internal
 */
export const RADIAL_CROSS_ANGLE = ANGULAR_RESOLUTION; // 1e-6

/**
 * ADR-110 D2 — two faces on an edge whose first-order angles about it are
 * this close are ordered by how each turns away a short step off the edge
 * (`RadialAngles.memberAngles`), not by that difference. Faces tangent
 * along an edge within the weld (a cylinder's wall on a box's bottom,
 * its top 3e-7 into the box) read apart by the rounding of a vertex the
 * weld moved, 1e-7 rad, past `TOLERANCES.radialAngleTie`; their order then
 * came from that rounding and changed with the frame (fuzz hunt
 * 4293349a53, run 66). Faces that turn alike keep their angles.
 * Radians. Basis: `ANGULAR_RESOLUTION`.
 * @internal
 */
export const RADIAL_TANGENT_TIE = ANGULAR_RESOLUTION; // 1e-6

/**
 * ADR-108 K7 (1) — the margin round a decal's `(u, v)` box on a closed
 * band, in the unit domain, inside which a cut all the way round the band
 * is read as running through the decal (`BandFeatures.cutClearOfFeatures`).
 * Conservative: a cut this close is refused, never cut through the decal.
 * Dimensionless. Basis: `decades(APPROXIMATION_REL, 3)`.
 * @internal
 */
export const BAND_FEATURE_UV_MARGIN = decades(APPROXIMATION_REL, 3); // 1e-3

/**
 * ADR-108 Layer 4 — the self-union's step off a piece to read the winding
 * number each side of it (`SelfUnion.selfUnionShell`): at least this
 * fraction of the shell's bounding diagonal, so both readings clear the
 * tessellation's rounding. Dimensionless. Basis:
 * `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const SELF_UNION_STEP_REL = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * ADR-108 Layer 4 — the same step as a fraction of the sample's distance
 * to the piece's outline, so a large piece is read well clear of its
 * surface; capped at half that distance, so the step stays over the piece.
 * Dimensionless. Basis: `decades(APPROXIMATION_REL, 4)`.
 * @internal
 */
export const SELF_UNION_STEP_REACH = decades(APPROXIMATION_REL, 4); // 1e-2

/**
 * ADR-113 D4 — the step along a curved edge, as a fraction of it, at which
 * the wall re-fit reads the edge's tangent at an end
 * (`OffsetWallTwist.tangentAt`). Dimensionless. Basis: `APPROXIMATION_REL`.
 * @internal
 */
export const TWIST_TANGENT_STEP = APPROXIMATION_REL; // 1e-6

/**
 * ADR-113 D4 — the central-difference step in the unit `(u, v)` square of a
 * ruled face at which the re-fit's thickness reads the face's normal
 * (`OffsetWallTwist.railThickness`). Dimensionless. Basis:
 * `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const TWIST_NORMAL_STEP = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * ADR-108 Layer 4 — how near the arcs a sweep kept past a tight turn
 * follows an ellipse or Bézier path edge along (`SweepArcSpline.ts`)
 * stand to the curve, as a fraction of the sweep's size. The chords they
 * replace stood ~2e-3 of the curve's radius off it. Dimensionless.
 * Basis: `decades(APPROXIMATION_REL, 2)`.
 * @internal
 */
export const SWEEP_ARC_SPLINE_FIT_REL = decades(APPROXIMATION_REL, 2); // 1e-4

/**
 * ADR-118 slice 3 — how far apart the two imprints' points of one seam
 * vertex must lie, as a fraction of the operands' size, before the sew
 * reads which of them lies nearer the faces there
 * (`SeamVertexPoint.ts`): closer is rounding, and either serves.
 * Dimensionless. Basis: `decades(RESOLUTION_REL, -3)`.
 * @internal
 */
export const SEAM_POINT_NOISE_REL = decades(RESOLUTION_REL, -3); // 1e-12

/**
 * Fuzz hunt bucket d51db0e2ea (eighth cause) — the sine of the
 * angle between two faces' surfaces below which the point both share
 * under a chord edge (`SharedRimPoint.ts`) is not solved for: the two
 * tangent planes meet along a line too ill-conditioned to place, and each
 * face reads the edge as before (a flat face the line, a curved face the
 * curve under it on its own surface). Dimensionless.
 * Basis: {@link RENDER_DEVIATION_REL} (1e-3): a chord edge's own sag.
 * @internal
 */
export const SHARED_RIM_TANGENT_SIN = RENDER_DEVIATION_REL; // 1e-3

/**
 * How far, relative to the profile's size, the fitted copy of a revolved
 * solid's Bézier or ellipse profile may stray from its true parallel
 * (`RevolvedHollow`, `RevolvedProfileCurve`): the parallel to such a curve
 * is no curve of its kind, so the copy is a chain of cubic Béziers fitted
 * to it. Dimensionless.
 * Basis: {@link APPROXIMATION_REL} (1e-6), the approximation quantum: the
 * band the kernel's tessellation chord and face planarity hold.
 * @internal
 */
export const REVOLVED_OFFSET_FIT_REL = APPROXIMATION_REL; // 1e-6

/**
 * The smallest rational weight a stored curve or surface may hold
 * (`StoredGeometryCheck`); its inverse is the largest. Past either, an
 * evaluation divides to nothing or overflows.
 * @internal
 */
export const STORED_WEIGHT_MIN = APPROXIMATION_REL;

/**
 * The smallest a stored number may be without being zero
 * (`StoredGeometryCheck`): below it a weight or a radius divides to
 * infinity.
 * @internal
 */
export const STORED_NUMBER_FLOOR = decades(APPROXIMATION_REL, -144); // 1e-150
