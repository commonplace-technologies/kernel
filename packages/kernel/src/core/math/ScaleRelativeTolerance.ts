/**
 * ScaleRelativeTolerance — the single scale-relative tolerance deriver
 * shared by ADR-080 (planar arrangement welding) and ADR-083 (3D kernel
 * dimensional tolerances), per ADR-083 decision C.
 *
 * The canonical form (ADR-083 D2): a dimensional tolerance is a
 * dimensionless relative constant (`WELD_REL`) multiplied by an operand
 * length scale `L`. `L` is derived operand-first — the diameter of the
 * operand's own points ({@link scaleFor}), the same in every frame — so each operand carries
 * its own tolerance domain (a detail plane and a site plane coexist)
 * rather than sharing one global model epsilon. Callers that have no
 * operand points fall back to a context scale.
 *
 * This module is the ONE home for both the constant and the formula.
 * ADR-080's shipped arrangement welding (`Arrangement2D.weldTolerance`,
 * `ArrangementFaceSync.planeTolerance`) delegates here; the 3D kernel
 * dimensional predicates (ADR-083) use the same deriver. Unifying the two
 * onto one module is ADR-083 D2, option A.
 */

import { APPROXIMATION_REL, FLOAT64_EPSILON, REFERENCE_SIZE, RESOLUTION_REL, decades } from './tolerances/basis';
import { pointSetDiameter } from './PointSetDiameter';
import { hypot3 } from './hypot';

/**
 * The dimensionless coincidence-relative constant. Multiply by an operand
 * length scale to get a dimensional coincidence/welding tolerance.
 *
 * WELD_REL = 1e-9: comfortably above the ~1e-15 relative float noise of
 * intersection arithmetic (so exact re-draws and crossings on shared lines
 * weld deterministically) and comfortably below any authorable feature
 * size (a 1 km site keeps micrometer fidelity). The tolerance is RELATIVE
 * TO THE OPERAND'S OWN EXTENT, not a global model bbox — each operand is
 * its own tolerance domain.
 *
 * @see ADR-083 §D2
 * @see ADR-080 §D2
 * @internal
 */
export const WELD_REL = RESOLUTION_REL; // 1e-9

/**
 * The relative-tolerance formula, in one place: a dimensional tolerance is
 * the dimensionless {@link WELD_REL} times an operand length scale.
 * @internal
 */
export function relativeCoincidenceTolerance(scale: number, magnitude = 0): number {
    return Math.max(WELD_REL * scale, coordinateFloor(magnitude));
}

/**
 * {@link relativeCoincidenceTolerance} of an axis-aligned box: its diagonal
 * is the scale and its farthest coordinate the magnitude. A mesh's vertex
 * box gives the linear tolerance every on-plane and on-line test of an edit
 * reads (the planar arrangement's plane tolerance, the erase's heal).
 * Returns 0 for an empty box.
 * @internal
 */
export function boxCoincidenceTolerance(
    min: { readonly x: number; readonly y: number; readonly z: number },
    max: { readonly x: number; readonly y: number; readonly z: number },
): number {
    if (min.x > max.x) return 0;
    return relativeCoincidenceTolerance(
        hypot3(max.x - min.x, max.y - min.y, max.z - min.z),
        Math.max(-min.x, max.x, -min.y, max.y, -min.z, max.z),
    );
}

/**
 * How many machine epsilons (`Number.EPSILON`, one ulp at 1) of the largest coordinate a coincidence
 * tolerance is never under. The operand-relative form
 * `WELD_REL · L` sizes a band by the operand's extent alone, and far from
 * the origin that drops below what the coordinates can resolve: a 10 cm
 * mullion at y = 4.5e6 m (a UTM site) gets 1e-10 m, while one ulp there is
 * 9.3e-10 m. Eight ulps leave room for the few operations a coordinate
 * goes through before a comparison (basis: `FLOAT64_EPSILON`); at coordinates
 * of the order of the extent it is a millionth of `WELD_REL · L`, so it
 * changes nothing there.
 * @internal
 */
export const COORDINATE_ULPS = 8;

/**
 * The least coincidence tolerance coordinates of size `magnitude` (the
 * largest absolute coordinate involved) can resolve: {@link
 * COORDINATE_ULPS} ulps of it.
 * @internal
 */
export function coordinateFloor(magnitude: number): number {
    return COORDINATE_ULPS * FLOAT64_EPSILON * magnitude;
}

/**
 * The largest absolute coordinate of `points` (0 for none), the
 * `magnitude` {@link relativeCoincidenceTolerance} and
 * {@link copyMatchTolerance} floor by.
 * @internal
 */
export function magnitudeFor(points: Iterable<{ x: number; y: number; z?: number }>): number {
    let m = 0;
    for (const p of points) {
        const a = Math.max(Math.abs(p.x), Math.abs(p.y), p.z === undefined ? 0 : Math.abs(p.z));
        if (a > m) m = a;
    }
    return m;
}

/**
 * The operand length scale `L` (ADR-083 D2, operand-first): the diameter
 * of `points`, the largest distance between two of them
 * ({@link pointSetDiameter}). It is the same in every frame: the diagonal
 * of the axis-aligned bounding box it replaces grew by up to √2 in the
 * plane and √3 in space as the points turned, so a band scaled by it
 * decided "touching" in one frame and "apart" in another. It equals that
 * diagonal on two points and on the corners of an axis-aligned box. 2D
 * when no point carries a `z` (matching the arrangement's 2D welding
 * form); 3D otherwise. Returns 0 for an empty set or one point.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function scaleFor(
    points: Iterable<{
        /** The x coordinate. */
        readonly x: number;
        /** The y coordinate. */
        readonly y: number;
        /** The z coordinate. Left out for a point in the plane. */
        readonly z?: number;
    }>,
): number {
    return pointSetDiameter(points);
}

/**
 * The length scale a band is derived from when its operand has none of its
 * own: an empty set, one point, or points that all coincide,
 * for which {@link scaleFor} answers `0`. A band of `REL · 0` decides by
 * bitwise equality, so every band deriver below takes the unit reference
 * size instead (`tolerances/basis.ts`'s `REFERENCE_SIZE`), which gives
 * back the absolute band the check had before it was made relative: the
 * same substitution {@link degenerateDistanceFloor}, `PointLocation` and
 * `contextLinearTolerance`'s callers already made by hand.
 * @internal
 */
export const NO_EXTENT_SCALE = REFERENCE_SIZE;

/**
 * The scale a band deriver multiplies by: `scale` when the operand has an
 * extent, {@link NO_EXTENT_SCALE} when it has none (`scale ≤ 0`, or not a
 * number).
 * @internal
 */
export function bandScale(scale: number): number {
    return scale > 0 ? scale : NO_EXTENT_SCALE;
}

/**
 * The dimensionless relative constant for the USER-FACING model-unit
 * coincidence tolerance (ADR-083 Phase 1, decision B auto-scale layer).
 *
 * `LINEAR_REL = 1e-6`: calibrated so a **unit-diagonal** context reproduces
 * `ToleranceContext`'s historical `linearTolerance` default (`1e-6`). A ~2 mm
 * watch context (diagonal ~2e-3) then auto-tightens to ~2e-9; a ~100 m site
 * (~1e2) auto-loosens to ~1e-4 — the hands-free watch/stadium fix (ADR-083
 * #1), no manual tuning. Deliberately ~3 orders looser than {@link WELD_REL}
 * (1e-9): this is the *human authoring* coincidence band, not the
 * kernel-internal exact-redraw weld.
 * @internal
 */
export const LINEAR_REL = APPROXIMATION_REL; // 1e-6

/**
 * The auto-scaled user-facing coincidence tolerance for a context, given the
 * context's own extent (its local AABB diagonal — see
 * `IGeometryKernel.getBoundingBox`). `LINEAR_REL · scale`, or `fallback` when
 * the context is empty / degenerate (`scale ≤ 0`) so a fresh or single-vertex
 * context keeps a sane band instead of collapsing to zero.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function contextLinearTolerance(
    scale: number,
    fallback: number,
    ratio: number = LINEAR_REL,
): number {
    return scale > 0 ? ratio * scale : fallback;
}

/**
 * The model's linear tolerance for an axis-aligned box: {@link LINEAR_REL}
 * times its diagonal, never under what its farthest coordinate can resolve
 * ({@link coordinateFloor}). A mesh's vertex box gives the band a
 * pass-through corner is tested against: three orders looser than
 * {@link boxCoincidenceTolerance}, so corners a Boolean computed through
 * single-precision coordinates (a few ulps of a float off their line) still
 * count as on it. Returns 0 for an empty box.
 * @internal
 */
export function boxLinearTolerance(
    min: { readonly x: number; readonly y: number; readonly z: number },
    max: { readonly x: number; readonly y: number; readonly z: number },
): number {
    if (min.x > max.x) return 0;
    return Math.max(
        LINEAR_REL * hypot3(max.x - min.x, max.y - min.y, max.z - min.z),
        coordinateFloor(Math.max(-min.x, max.x, -min.y, max.y, -min.z, max.z)),
    );
}

/**
 * The dimensionless relative constant for the KERNEL-INTERNAL face-planarity
 * band (ADR-083 Phase 1, Family 1). Unlike the weld (decision B → user-facing
 * `toleranceContext`), planarity is a genuine kernel topological decision, so
 * it stays a kernel scale-relative tolerance per ADR-083 D2.
 *
 * `PLANARITY_REL = 0.01`: calibrated to reproduce the historical absolute
 * `0.01` face-planarity default (the removed auto-fold gate's) at unit
 * face-extent, so the relative band matches the old absolute one for
 * typical faces and only the scale extremes change. NOTE: `0.01` (1% of the
 * face's own extent) is *anomalously loose* — 4 orders looser than
 * `TOLERANCES.facePlanarity` (1e-6). Tightening toward `facePlanarity` is a
 * deliberate calibration decision (it would reject more near-flat faces)
 * — deferred to a live test rather than baked in here.
 * @internal
 */
export const PLANARITY_REL = 0.01;

/**
 * Scale-relative face-planarity band: `PLANARITY_REL · scale`
 * ({@link NO_EXTENT_SCALE} for a zero scale).
 * @internal
 */
export function planarityBand(scale: number, rel: number = PLANARITY_REL): number {
    return rel * bandScale(scale);
}

/**
 * The relative band for the planarity checks whose legacy tolerance is
 * `TOLERANCES.facePlanarity` (`1e-6`): `MeshValidator.isLoopPlanar`,
 * `PointLocation`'s containment and outer-loop flatness,
 * `PlanarPolicy` and `RuledSurface.isEffectivelyPlanar` (ADR-083 Family 1).
 *
 * Decision 2026-10-16 ("keep each check's own"): each
 * of these takes `1e-6 · L`, the value it had at unit extent, rather than
 * {@link PLANARITY_REL}'s 1%, which stays the band of the checks that
 * already read it before ADR-083 (legacy `0.01`). Measured before the ruling: at 1% a second
 * Boolean on a tangent-developable wall bailed its re-fit
 * (`TrimmedPatchRefit.test.ts`) and a disc promoted off a tilted frustum
 * came out open; at `1e-6 · L`
 * both pass.
 * @internal
 */
export const FACE_PLANARITY_REL = APPROXIMATION_REL; // 1e-6

/**
 * The relative band for a check whose legacy tolerance is `legacyDefault`
 * (`TOLERANCES.facePlanarity`): `FACE_PLANARITY_REL · scale`, unless the
 * caller asked for a looser band than the default (a caller that builds its
 * own, such as `ImprintMonogon`'s `planarityBand`), which it keeps.
 * @internal
 */
export function facePlanarityBand(scale: number, callerTol: number, legacyDefault: number): number {
    return callerTol > legacyDefault ? callerTol : FACE_PLANARITY_REL * bandScale(scale);
}

/**
 * The dimensionless relative constant for the KERNEL-INTERNAL degenerate-loop
 * AREA floor (ADR-083 Phase 1, the `detectFace` degenerate-area gate family).
 *
 * DIMENSIONAL HONESTY (ADR-083 D1). The gated quantity is the squared length
 * of a loop's Newell vector — `|N|² = (2·A)²`, which carries **[L⁴]**, not
 * [L²]. So the floor cannot be `REL · L`: it must be the SQUARE of an
 * area-shaped floor, `(AREA_REL · L²)²`, with `L` the loop's own
 * diameter (operand-first per D2). See {@link degenerateAreaFloorSq}.
 *
 * `AREA_REL = 1e-5`: calibrated to reproduce `FaceDetection.detectFace`'s
 * historical absolute floor at UNIT loop extent. The legacy gate rejected
 * `|N|² < 1e-10`; at `L = 1` the new form gives `(1e-5 · 1²)² = 1e-10` —
 * identical, so unit-scale verdicts are unchanged. In true-area terms the
 * floor is `|N| < AREA_REL·L² ⇔ A < (AREA_REL/2)·L²`, i.e. a loop is
 * degenerate when its area is below 5e-6 of its own bounding square — an
 * aspect-ratio (sliver) test, which is exactly what a *degeneracy* gate
 * should be, rather than an absolute size test.
 *
 * WHY THE ABSOLUTE FORM WAS A BLOCKER: at a ~2 mm watch extent (`L ≈ 2.9e-3`)
 * a legitimate 2.4e-3 × 1.6e-3 rectangle has `|N|² ≈ 5.9e-11 < 1e-10`, so the
 * legacy gate rejected it and `addCuboidShell` threw — watch-scale authoring
 * was impossible under the absolute floor (found by the ADR-083 3-scale
 * fuzz corpus, `ExactTopologyScaleFuzz.test.ts`). The relative form
 * admits it with ~10 orders of margin while still rejecting true slivers.
 *
 * THE OTHER DIRECTION (intentional; flagged for review): relativizing a
 * DEGENERACY test necessarily turns it into an aspect-ratio test, so at large
 * extents the relative floor is the STRICTER one — a 1 km × 1 mm strip
 * (aspect 1e-6 < `AREA_REL`) is now degenerate where the absolute floor minted
 * a face. That is the honest reading of "degenerate" (a loop whose area is
 * ~zero *relative to its own extent* is a line), and it is the same
 * band-order flip the ADR documents for the weld / planarity families at site
 * scale. Locked by `FaceDetection.scaleRelativeArea.test.ts`.
 * @internal
 */
export const AREA_REL = decades(APPROXIMATION_REL, 1); // 1e-5

/**
 * The scale-relative degenerate-loop floor for a Newell-vector **squared
 * length** (`[L⁴]`): `(AREA_REL · scale²)²`, where `scale` is the loop's own
 * diameter ({@link scaleFor}).
 *
 * A zero-extent loop (`scale ≤ 0`: every vertex coincident) takes
 * {@link NO_EXTENT_SCALE}, so the floor is the legacy absolute `1e-10` and
 * the loop's `|N|² = 0` is rejected, as it was before the floor was
 * relative.
 * @internal
 */
export function degenerateAreaFloorSq(scale: number, rel: number = AREA_REL): number {
    const L = bandScale(scale);
    const areaFloor = rel * L * L; // [L²]
    return areaFloor * areaFloor; // [L⁴] — comparable to |Newell|²
}

/**
 * The dimensionless relative constant for the CONTAINMENT chord-deviation
 * budget (ADR-083 Phase 1, Family 1) — the densification allowance
 * `PointLocation` uses when it flattens a face's curved boundary into the 2D
 * polygon (planar branch) or the `(u, v)` polygon (ruled branch) that the
 * even-odd `pointInLoop2D` test consumes.
 *
 * `CHORD_DEV_REL = 1e-5`: calibrated to reproduce the historical absolute
 * `CHORD_DEV = max(planarTolerance · 0.1, 1e-5)` floor at UNIT face extent
 * (the `max` pinned it at `1e-5` for every default caller, since
 * `planarTolerance` defaulted to `1e-6` ⇒ `1e-7 < 1e-5`), so unit-scale
 * containment verdicts are unchanged.
 *
 * WHY THIS IS NOT THE RENDER DEVIATION (the precedent, and the
 * one real alternative). An earlier merge sag gate derives its budget from
 * the render deviation because it measures a *rendered* deviation and is
 * answerable to the *renderer's* contract — same quantity, same consumer, so
 * the fidelity knob should not get its own constant. Containment fails both
 * halves of that test:
 *
 *  1. **Wrong consumer.** The chord here is never rasterized; it feeds a
 *     BINARY TOPOLOGICAL verdict (inside / outside), whose correctness scale is
 *     the operand's own extent, not a viewing budget. Two faces of different
 *     size demand the same *relative* boundary fidelity, not the same absolute
 *     sag.
 *  2. **It would have made watch scale strictly worse.** The render deviation
 *     was then an ABSOLUTE `0.005` tuned for room-scale rendering. On the ~2 mm
 *     watch face this ADR exists to unblock, `0.005` is TEN TIMES the entire
 *     model diagonal — every arc would collapse to a single chord and the
 *     polygon would not represent the loop at all. Adopting the render contract
 *     verbatim swaps one absolute constant for a looser absolute constant; it
 *     does not make the quantity dimensionally honest.
 *
 * A LATENT BUG THE RELATIVE FORM FIXES. The legacy site's own comment claimed
 * the budget was "tight enough that the worst-case misclassification band is
 * well below the planarity tolerance the caller is already accepting". Under
 * the absolute pair that claim was FALSE and in fact inverted: `CHORD_DEV`
 * (`1e-5`) was 10× LOOSER than the `planarTolerance` (`1e-6`) it was supposed
 * to sit under. In the relative form the chord budget is `1e-5 · L` against a
 * planarity band of `PLANARITY_REL · L = 0.01 · L`, i.e. 1/1000 of the band —
 * so the comment's intended relation holds for the first time, and holds at
 * EVERY scale (both sides carry [L], so the ratio is scale-invariant).
 * @internal
 */
export const CHORD_DEV_REL = decades(APPROXIMATION_REL, 1); // 1e-5

/**
 * The scale-relative containment chord-deviation budget: `CHORD_DEV_REL ·
 * scale`, where `scale` is the OPERAND's own extent (the face's boundary
 * extent — operand-first per ADR-083 D2).
 *
 * A zero-extent operand (`scale ≤ 0`) takes {@link NO_EXTENT_SCALE}, the
 * legacy absolute budget `1e-5`: a zero budget would drive adaptive arc
 * tessellation to subdivide without bound.
 * @internal
 */
export function containmentChordDeviation(
    scale: number,
    rel: number = CHORD_DEV_REL,
): number {
    return rel * bandScale(scale);
}

// THE RENDER DEVIATION is relative too (decision 2026-10-21, "Relative
// 1e-3"): every curve and surface is chorded at `RENDER_DEVIATION_REL` of
// its own size (`RenderDeviation.ts`), a function of the edge alone, so
// the two faces of an edge still read identical samples. The viewport
// caps it by the model's size (`displayDeviationFor`); the kernel never
// does. The absolute 0.005 it replaced and the trimmed-patch cells'
// scale-relative floor under it (`gridRenderDeviationRel`) are gone.

/**
 * The dimensionless relative constant for the CONTAINMENT residual band
 * (ADR-083 Phase 1, Family 1) — how far off a ruled patch a query point may
 * sit and still be considered "on the face" by
 * `PointLocation`'s ruled branch.
 *
 * `RESIDUAL_REL = 1e-6`: calibrated to reproduce the historical absolute
 * `planarTolerance` default (`1e-6`) at UNIT face extent, so unit-scale
 * verdicts are unchanged. The gated quantity is a SQUARED distance
 * (`distSq > tol²`), so the comparable floor is {@link residualBandSq}, not
 * this constant times a length.
 * @internal
 */
export const RESIDUAL_REL = APPROXIMATION_REL; // 1e-6

/**
 * The scale-relative containment residual band, SQUARED (`[L²]` — comparable
 * to a `distanceToSquared` residual): `(RESIDUAL_REL · scale)²`.
 *
 * DIMENSIONAL HONESTY (ADR-083 D1): the ruled branch compares
 * `sampleUV.distSq` — a squared length — against `tolerance · tolerance`. The
 * relative form must therefore square the band, not the scale: `(REL · L)²`
 * carries [L²] and matches. (Contrast {@link degenerateAreaFloorSq}, whose
 * gated quantity is `|Newell|²` = [L⁴] and so squares an AREA-shaped floor.)
 * @internal
 */
export function residualBandSq(scale: number, rel: number = RESIDUAL_REL): number {
    const band = rel * bandScale(scale); // [L]
    return band * band; // [L²] — comparable to distanceToSquared
}

/**
 * The dimensionless relative constant for an EXACT-COPY match: is this
 * position the stored control point it was copied from? (ADR-083 Phase 2,
 * Wave 2 — the face-kind policies' vertex-to-control matches.)
 *
 * `COPY_MATCH_REL = 1e-12`: the absolute `zeroVectorLength` the matches
 * used, reproduced at UNIT control-net extent. Relative, a copy still
 * matches when float noise on coordinates near 1e5 exceeds 1e-12, and a
 * point a few millionths of a 2 mm net away is no longer its control.
 * Callers pass the net's {@link magnitudeFor} too, so a net far from the
 * origin is never matched tighter than its coordinates resolve (a 1 m patch at 1e5 got 1e-12, a fourteenth of an ulp).
 * @internal
 */
export const COPY_MATCH_REL = decades(RESOLUTION_REL, -3); // 1e-12

/**
 * The exact-copy match radius for a control net of the given extent (a
 * length, `[L]`): `COPY_MATCH_REL · scale`, `scale` from {@link scaleFor}
 * over the net's controls.
 * @internal
 */
export function copyMatchTolerance(scale: number, magnitude = 0): number {
    return Math.max(COPY_MATCH_REL * scale, coordinateFloor(magnitude));
}

/**
 * The dimensionless relative constant for a DEGENERATE EXTRUSION or OFFSET
 * distance (ADR-083 Phase 2, Wave 3): a prism, a carve, a bump or an
 * offset whose distance is below `DEGENERATE_DISTANCE_REL · L`, `L` the
 * extent of the loop it moves, is refused as zero-thickness.
 *
 * `DEGENERATE_DISTANCE_REL = 1e-9`: the absolute floor these gates had,
 * reproduced at unit extent, and the same ratio as {@link WELD_REL}, so a
 * distance the weld would collapse is never built. Before, a 100 m face
 * could be pushed 5e-8 (below its own weld band) and a 2 mm face could not
 * be pushed 1e-10 (500 times its weld band).
 * @internal
 */
export const DEGENERATE_DISTANCE_REL = RESOLUTION_REL; // 1e-9

/**
 * The degenerate-distance floor for a loop of extent `scale`:
 * `rel · scale`, or `rel` itself (the old absolute floor, via
 * {@link bandScale}) when the loop has no extent. Callers refuse `!(|d| > floor)`.
 * @internal
 */
export function degenerateDistanceFloor(scale: number, rel: number = DEGENERATE_DISTANCE_REL): number {
    return rel * bandScale(scale);
}
