/**
 * Canonical kernel-internal tolerance values.
 *
 * Every kernel-internal consumer that needs a tolerance threshold should
 * import from this module rather than defining its own magic number.
 * The single source of truth makes it possible to reason about
 * cumulative-error budgets — particularly for operations that compose,
 * such as the BSP-tree Booleans coming in
 * ADR-036
 * on tessellated curved faces.
 *
 * # Scope
 *
 * These tolerances govern **kernel-internal numerical decisions** — when
 * a determinant is "effectively zero," when a triple product
 * "effectively vanishes," when two basis vectors are "effectively
 * orthogonal." They are properties of the floating-point regime the
 * kernel operates in and the conditioning of the constructions it
 * supports.
 *
 * Out of scope (these belong in their own modules and should not move
 * here):
 *  - **User-facing tolerances** (snap radius, pick aperture, model-unit
 *    coincidence threshold) — those live in
 *    {@link file://./../ToleranceContext.ts ToleranceContext} and are
 *    runtime-reconfigurable per user / per session.
 *
 * # One stated source
 *
 * This table is DEFINED here and STATED through
 * {@link file://./../ToleranceContext.ts ToleranceContext}:
 * `toleranceContext.kernel` is this frozen object, and
 * `describeToleranceModel()` (ToleranceModel.ts) lists every entry with its value and
 * {@link TOLERANCE_DIMENSIONS} dimension beside the user-facing values and
 * the ADR-083 scale-relative ratios — the one object a tolerant-modeling
 * kernel is configured from (ADR-041, amendment of 2026-10-19). Kernel call
 * sites keep importing `TOLERANCES` from here; both spellings read the
 * same number. A named module constant that duplicates an entry reads the
 * entry (`const X = TOLERANCES.<key>`) rather than repeating the literal.
 *  - **Tolerances on tool-driven heuristics** (snapping scoring,
 *    occlusion penalty thresholds) — those live in their tool / snapping
 *    modules and are part of the policy surface, not the geometry kernel.
 *  - **Export-format precision** (STL/IFC rounding) — those track the
 *    file format's own precision convention, not the kernel's internal
 *    epsilon regime.
 *
 * # Basis
 *
 * Every value is a basis quantum (`./tolerances/basis.ts`) shifted by
 * whole decades (`decades(q, k)`), to the bit of the literal kept beside
 * it; a dimensional one carries `REFERENCE_SIZE` to its power, checked
 * against `TOLERANCE_DIMENSIONS`. The decade is today's calibration
 * (architectural scale); moving it is plan 041 P3. ADR-041 holds the
 * rationale and the research backlog.
 *
 * # User configurability
 *
 * **Not in v1.** `ToleranceContext` exposes the table read-only. A future
 * user-tunable precision would route the reads through
 * `toleranceContext.kernel`, one getter returning a different table.
 *
 * @see ADR-036
 * @see ADR-041
 */

import { ANGULAR_RESOLUTION, ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL, PARAM_RESOLUTION, REFERENCE_SIZE, RESOLUTION_REL, UNIT_ZERO, UNIT_ZERO_SQ, decades } from './tolerances/basis';

/**
 * Canonical kernel-internal tolerance values, frozen at module load.
 *
 * Each constant documents:
 *  - **Gates:** which kernel decision (or family of decisions) consumes it.
 *  - **Empirical range:** what magnitudes the underlying computation
 *    actually produces on representative inputs.
 *  - **Migration status:** which existing constant(s) this canonicalizes.
 *
 * Reading: `TOLERANCES.<key>` is a plain `number`. The `Object.freeze`
 * guarantees no caller can mutate the table at runtime (TypeScript's
 * `readonly` is compile-time only).
 * @internal
 */
export const TOLERANCES = Object.freeze({
    /**
     * Generic zero-magnitude-vector / zero-length threshold used by the
     * kernel's degeneracy guards. A `Vector3` whose length is below
     * this is treated as the zero vector for orientation / tangent /
     * normal purposes.
     *
     * **Gates:**
     *  - Tangent-vector degeneracy in Bezier / rational-Bezier evaluators
     *    (`RationalBezierMath.rationalBezierTangentAt`,
     *    `BezierMath.bezierTangentAt`, `BezierGeneralMath`).
     *  - Surface-normal degeneracy in
     *    `TangentDevelopableUnfold.unfoldTangentDevelopable`.
     *  - Polyline-edge-coincidence pop guard in HalfEdgeMesh face
     *    detection.
     *  - First-form-area zero guards in `Unfold.ts` / `RuledSurfaceSampler.ts`.
     *
     * **Empirical range:** `Vector3` lengths produced by the kernel sit
     * near `O(L)` (world scale) for valid geometry. Degenerate cases
     * collapse to `< 1e-15` at machine precision; `1e-12` is the
     * comfortable safety margin that admits "harmless drift from a
     * machine-epsilon-clean construction" while still flagging "the
     * vector has effectively no length."
     *
     * **Migration:** consolidates many `< 1e-12` zero-vector guards
     * across `RationalBezierMath`, `BezierMath`, `BezierGeneralMath`,
     * `TangentDevelopableMath`, `TangentDevelopableUnfold`, `ArcMath`,
     * `Unfold`, `RuledSurfaceSampler`, the STL exporter,
     * `analysis/GaussianCurvature`, `half-edge/OffsetSurface`.
     */
    zeroVectorLength: UNIT_ZERO, // 1e-12

    /**
     * Orthonormality drift cap for arc basis frames `(normal, refAxis)`
     * after Gram–Schmidt re-normalization.
     *
     * **Gates:** the post-`normalizeArcBasis` sanity test in
     * `ArcOrthonormality.test.ts`; `MeshValidator` rule 19 (an arc frame
     * outside it is reported); and `edgeCurveFromJSON`, which repairs a
     * loaded frame inside it and keeps one outside it verbatim for rule
     * 19. `normalizeArcBasis`'s own fixed-point band is
     * the much tighter ulp-scale `ARC_BASIS_FIXED_POINT_EPS`.
     *
     * **Empirical range:** Gram–Schmidt produces a dot product between
     * two unit vectors at `~1e-15` (one or two ULPs of `cos(θ)` evaluation).
     * `1e-12` is the comfortable headroom that does not depend on
     * platform libm minutiae.
     *
     * **Migration:** documents (does not yet move at-rest call sites)
     * the cap used by the arc-orthonormality regression. The constant
     * is exposed so future ArcCurve assertions and the BSP-Boolean
     * curved-face tessellator can share the threshold.
     */
    arcOrthonormality: UNIT_ZERO, // 1e-12

    /**
     * Minimum weight magnitude for rational Bezier control points. A
     * weight below this is treated as a singular configuration; the
     * dependent evaluators return zero rather than dividing through.
     *
     * **Gates:** rational denominator `|D(t)|` checks in
     * `RationalBezierMath.pointOnRationalBezier` and
     * `RationalBezierMath.rationalBezierTangentAt`. (The denominator is
     * a weighted sum, so it can collapse to `1e-20` when controls are
     * positioned adversarially even if every individual weight is
     * positive.)
     *
     * **Empirical range:** valid rational geometry produces denominators
     * `O(max(w_i))`. `1e-20` is the "definitely singular, divide-by-zero
     * imminent" floor — a defensive guard, not a meaningful tolerance.
     *
     * **Migration:** documents the existing `|ww0| < 1e-20` and
     * `|D| < 1e-20` guards in `RationalBezierMath`.
     */
    minWeight: decades(UNIT_ZERO_SQ, 4), // 1e-20

    /**
     * Scale-invariant Lang–Röschel developability residual threshold.
     *
     * **Gates:** the ladder-coplanarity verdict in
     * `BezierMath.isLangRoschelDevelopable`.
     *
     * **Empirical range:** the dimensionless ratio
     * `|triple| / L³` is `~0` for analytically-developable patches and
     * `~1e-9` to `~1e-3` for near-developable ones. `1e-9` is the
     * threshold below which we declare the patch developable — tight
     * enough to reject genuine non-developability, loose enough to admit
     * degree-elevated developables at high `n` / architectural `L`.
     *
     * **Migration:** shares its magnitude regime with the minimum-ruling
     * guard `LANG_ROSCHEL_MIN_RULING`.
     */
    developability: RESOLUTION_REL, // 1e-9

    /**
     * Minimum ruling magnitude for developability checks. A rung's
     * ruling vector `d_j` shorter than this collapses the triple-product
     * vacuously and the developability verdict cannot be trusted.
     *
     * **Gates:** the per-rung guard in `BezierMath`
     * (`LANG_ROSCHEL_MIN_RULING`).
     *
     * **Empirical range:** valid rulings sit at `O(L)` (world scale);
     * `1e-9` is the "this rung is geometrically degenerate, refuse to
     * evaluate" floor.
     *
     * **Migration:** consolidates `LANG_ROSCHEL_MIN_RULING` in
     * `BezierMath`.
     */
    minRulingMagnitude: RESOLUTION_REL * REFERENCE_SIZE, // 1e-9

    /**
     * Apex-collapse-extrude floor: the minimum |distance| for which the
     * untapered extrude path is allowed to run. Below this the
     * coincident new-vertex positions corrupt `sortEdgesAtVertex`'s
     * tangent-plane sort.
     *
     * **Gates:** `HalfEdgeMesh.extrudeFace` rejection path, plus the
     * same-magnitude guards in `CuboidBuilder`, `SubRegionExtrude`,
     * `OffsetSurface`, `PropagateGrain`, `RuledSurface`, `Revolve`,
     * `Loft`.
     *
     * **Empirical range:** drag-start seeds use `1e-9` deliberately
     * (`MIN_EXTRUDE_DRAG_SEED`); valid extrude depths are `O(L)`.
     * `1e-9` is the "below this it's a degenerate drag-start seed, not
     * a real extrusion" floor.
     *
     * **Migration:** consolidates the cluster of `> 1e-9` /
     * `< 1e-9` magnitude guards across the extrude / offset / loft
     * authoring families.
     */
    minExtrudeDistance: RESOLUTION_REL * REFERENCE_SIZE, // 1e-9

    /**
     * Signed-volume sign-flip tolerance for closed-mesh validation. A
     * closed mesh whose signed volume sits within this magnitude of
     * zero is treated as "near-degenerate, not a real inversion."
     *
     * **Gates:** the signed-volume orientation check in
     * `MeshValidator.validateMesh` (Phase 10 rule).
     *
     * **Empirical range:** valid closed meshes produce volumes `O(L³)`;
     * a collapsed cuboid sits near `0`. `1e-9` rejects sign-flips
     * with comfortable headroom while still admitting "flat collapse."
     *
     * **Migration:** consolidates `VOL_TOL` in `MeshValidator`.
     */
    signedVolume: RESOLUTION_REL * REFERENCE_SIZE ** 3, // 1e-9

    /**
     * Ray-parity classifier tolerance for point-in-polyhedron tests.
     * Looser than other classifier tolerances because ray-plane
     * intersections amplify FP error on near-parallel configurations.
     *
     * **Gates:** `VolumeClassifier.pointInPolyhedron` default tolerance
     * (`DEFAULT_RAY_PARITY_TOLERANCE`).
     *
     * **Empirical range:** ray-face crossings at glancing angles can
     * accumulate FP error in `O(1e-8)` per crossing; `1e-7` gives
     * one decimal digit of headroom on the per-crossing error budget.
     *
     * **Migration:** consolidates `DEFAULT_RAY_PARITY_TOLERANCE` in
     * `VolumeClassifier`.
     */
    rayParity: decades(APPROXIMATION_REL, -1), // 1e-7

    /**
     * Face-planarity tolerance — max admissible perpendicular distance
     * of any corner vertex of a `kind: 'planar'` face from the face's
     * fitted plane. Mirrors the existing `isLoopPlanar` 1e-6 threshold
     * inside `MeshValidator`'s rule 8d (hole-loop planarity gate) and
     * the `pointInFaceTrimmed` containment tolerance default. Shared
     * with ADR-043's per-face-kind invariant policies as the planarity
     * gate for the `planar` policy's confirm / permit decision on
     * vertex translation.
     *
     * **Gates:**
     *  - The planarity verdict in ADR-043's `PlanarPolicy.analyzeEdit`
     *    (translate-vertex out-of-plane → confirm; coplanar pair
     *    merge → permit; otherwise → confirm).
     *  - The `MeshValidator` `isLoopPlanar` hole-gate (still defaulted
     *    to 1e-6 inline; this constant documents the value).
     *
     * **Empirical range:** corner vertices on valid planar faces sit
     * exactly on the fitted plane (`< 1e-15` at machine precision); a
     * "you nudged a vertex slightly out of plane" gesture lands at
     * `~1e-3` to `~1`. `1e-6` is the conservative band that admits
     * "double-precision drift from a clean construction" while still
     * flagging "this is no longer a planar face."
     *
     * **Migration status:** documents the threshold for ADR-043's
     * planar policy. Existing inline `1e-6` planarity literals in
     * `MeshValidator` and `HalfEdgeMesh.pointInFaceTrimmed` are slated
     * for a separate consolidation pass per ADR-041's migration
     * policy.
     */
    facePlanarity: APPROXIMATION_REL * REFERENCE_SIZE, // 1e-6

    /**
     * Chord-error tolerance for Boolean-tessellation gateway.
     *
     * **Gates:** the BSP-Booleans triangle-list construction (ADR-036
     * Phase 2). Doubly-curved face kinds (rational Bezier, NURBS,
     * tangent-developable, ruled) tessellate to planar triangles for
     * Boolean purposes at this chord-error budget. The resulting BSP
     * mesh is re-tagged with the parametric surface kind in Phase 6.
     *
     * **Empirical range:** speculative until Phase 2 ships. The
     * starting value matches the kernel's existing
     * `DEFAULT_CHORD_TOLERANCE` (1e-6 in the retired `FaceSplitter`).
     * The research backlog in ADR-041 calls this out as the
     * highest-stakes tolerance to validate empirically.
     *
     * **Migration status:** not yet wired — ADR-036 Phase 2 will
     * consume this constant when the BSP tessellation gateway lands.
     * Exposed now to commit the API and let the research backlog refer
     * to a concrete identifier.
     */
    booleanTessellationChord: APPROXIMATION_REL * REFERENCE_SIZE, // 1e-6

    /**
     * Dimensionless `sin(θ)` threshold for triangle / vector degeneracy.
     * Used where the kernel checks "are two vectors nearly parallel?" via
     * `|cross(a, b)| / (|a| · |b|)` — the scale-invariant equivalent of
     * "is the cross product near zero?" without unit pitfalls.
     *
     * **Gates:**
     *  - `PlanarPolicy.facePlane` triangle-fan degeneracy filter (ADR-043
     *    Phase A, addressed review).
     *  - Any future "are these two edges collinear?" check should use
     *    this rather than comparing a cross-product magnitude to a
     *    length-unit tolerance.
     *
     * **Empirical range:** `1e-9` corresponds to θ < ~3.16 × 10⁻⁵ rad
     * (~0.0018°), which is far below user-perceptible deviation but
     * comfortably above FP noise.
     *
     * **Migration status:** consolidates an inline constant in
     * `PlanarPolicy.ts` introduced by an earlier review fix.
     */
    sinThetaDegeneracy: decades(ANGULAR_RESOLUTION, -3), // 1e-9

    /**
     * Dimensionless `1 - |cos θ|` threshold for normal-vector parallelism.
     * Used where the kernel checks "are these two surface normals nearly
     * parallel?" without conflating the answer with a distance tolerance.
     *
     * For small θ, `1 - cos θ ≈ θ²/2`, so this threshold corresponds to
     * θ ≲ √(2 · 1e-12) ≈ 1.41 × 10⁻⁶ rad — within FP noise for
     * architectural-scale geometry.
     *
     * **Gates:**
     *  - `PlanarPolicy.analyzeEdit` merge-faces planarity check (ADR-043
     *    Phase A, addressed review).
     *
     * **Empirical range:** the previous code compared
     * `parallelMagnitude` against `TOLERANCES.facePlanarity` (1e-6, a
     * length-unit tolerance). The dimensional split exposes that the
     * historical numeric was, in effect, a much-looser angular threshold
     * than 1e-12. The conservative tightening here is intentional — two
     * faces whose normals differ by > 1.4 µrad are NOT coplanar by any
     * downstream geometric standard.
     *
     * **Migration status:** consolidates an inline constant in
     * `PlanarPolicy.ts` introduced by an earlier review fix.
     */
    normalParallelism: ANGULAR_RESOLUTION_SQ, // 1e-12

    /**
     * `1 - |cos θ|` (equivalently small-angle radian) threshold for "two
     * directions are effectively parallel" at the placement-frame scale.
     * Coarser than {@link normalParallelism} (1e-12) because it gates a
     * *frame-construction* singularity, not a coplanarity verdict: below it,
     * a reference axis is treated as parallel to a tangent and the frame's
     * up-reference is swapped to the fallback axis.
     *
     * **Gates:**
     *  - The vertical-tangent up-reference swap in `Sweep.fixedUpFrame`
     *    (`|forward · worldZ| > 1 − tangentParallelism` → fall back to
     *    world-X), and the straight-join cutoff in
     *    `Sweep.assertPathNotTooTightForProfile` (a turn angle `θ <
     *    tangentParallelism` rad is treated as a straight join with infinite
     *    turning radius). Mirrors the existing inline `> 1 − 1e-6`
     *    near-parallel guard in `OffsetSurface.ts`.
     *
     * **Empirical range:** `1e-6` corresponds to θ ≲ √(2·1e-6) ≈ 1.4 × 10⁻³
     * rad (~0.08°) for the `1 − cos` form, and 1e-6 rad directly for the
     * small-angle form — both far below user-perceptible frame skew while
     * comfortably above FP noise on a normalized dot product.
     *
     * **Migration status:** consolidates the `1 − 1e-6` parallel guard and
     * the `θ < 1e-6` straight-join cutoff introduced by ADR-029 S1 (`Sweep`).
     */
    tangentParallelism: ANGULAR_RESOLUTION, // 1e-6

    /**
     * Squared-length floor for an **in-plane-projected** edge direction —
     * "is this profile edge, after its surface-normal component is removed,
     * long enough to define an in-plane basis axis?" Compared against a
     * SQUARED magnitude (`Vector3.lengthSq`), so its scale is one order below
     * the linear {@link zeroVectorLength} floor; `1e-16 = (1e-8)²` flags an
     * edge whose in-plane component has collapsed to numerical noise.
     *
     * **Gates:** the in-plane `u`-axis selection in
     * `Sweep.computeProfileBasis` / `Sweep.profilePerpendicularExtent` (skip
     * an edge whose projected `dir.lengthSq()` is below this and try the
     * next).
     *
     * **Empirical range:** a valid profile edge projects to an in-plane
     * direction of `O(L)` length (so `O(L²)` squared); a near-normal-aligned
     * edge collapses toward `0`. `1e-16` is the "this projected direction is
     * effectively zero" floor for the squared comparison.
     *
     * **Migration status:** consolidates the inline `> 1e-16` projected-
     * direction guard introduced by ADR-029 S1 (`Sweep`).
     */
    inPlaneProjectionLengthSq: decades(RESOLUTION_REL ** 2, 2) * REFERENCE_SIZE ** 2, // 1e-16

    /**
     * Squared-length floor for a **path segment** — "are two consecutive
     * path vertices coincident (a zero-length segment)?" Compared against a
     * SQUARED magnitude (`Vector3.distanceToSquared`), so its scale is one
     * order below the linear {@link zeroVectorLength} floor; `1e-24 = (1e-12)²`
     * flags a segment whose endpoints have collapsed onto each other at the
     * kernel's zero-length precision.
     *
     * **Gates:** the zero-length-segment rejection in
     * `Sweep.assertPathHasNoZeroLengthSegments` (the up-front guard in
     * `sweepProfileAlongPath` — a zero-advance station would emit a
     * degenerate zero-area strip ring). Mirrors the linear
     * {@link zeroVectorLength} verdict ("this vector has effectively no
     * length") for the squared distance between two path vertices.
     *
     * **Empirical range:** a valid path segment spans `O(L)` (world scale),
     * so its squared length is `O(L²)`; coincident vertices collapse to
     * `< 1e-30` at machine precision. `1e-24` is the squared analog of the
     * `1e-12` linear zero-length floor — the comfortable margin that admits
     * "harmless drift from a machine-epsilon-clean construction" while still
     * flagging "the segment has effectively zero length."
     *
     * **Migration status:** introduced by ADR-029 S1 (sweep robustness)
     * as the squared coincidence floor for the `sweepProfileAlongPath`
     * zero-length-segment guard.
     */
    coincidentPathVertexLengthSq: UNIT_ZERO_SQ * REFERENCE_SIZE ** 2, // 1e-24

    /**
     * Relative inset, along the vertex→centroid vector, applied to each
     * outer-loop vertex before it is used as a wall-depth RAY ORIGIN in
     * a wall's facing-faces limit — the fraction that makes the sample
     * strictly INTERIOR to its face.
     *
     * **Gates:** `OffsetWall.facingWallLimits` (ADR-101). It was introduced
     * for the ADR-030 compositor shell's over-thick preflight
     * (`Shell.inwardRaySamples`), which was deleted 2026-10-02.
     *
     * **What goes wrong without it.** Both guards sample a face's centroid
     * PLUS every outer-loop vertex and cast inward along the face normal,
     * taking the nearest hit on any other face as the local wall depth.
     * From a raw CORNER that ray is coplanar with the two side faces that
     * meet the face there. On an axis-aligned box it is EXACTLY coplanar:
     * `rayTriangle`'s degenerate-determinant branch rejects it,
     * no hit lands, and the sample reads `+Infinity` — harmless, and the
     * reason the defect stayed invisible on every axis-aligned fixture. On
     * a solid whose footprint is rotated in plan the ray is only NEARLY
     * coplanar: the determinant is tiny but non-zero, the scaled
     * barycentric tests pass on roundoff, and the hit parameter comes back
     * `t ≈ 0` because the ray ORIGIN lies on the side face's plane. The
     * measured wall depth then collapsed to the ray-origin nudge itself
     * (`RAY_ORIGIN_NUDGE_ABS`, `1e-7`), so the guard refused EVERY
     * thickness on EVERY non-axis-aligned solid.
     *
     * **Why this magnitude (and why relative).** Once the origin sits a
     * distance `δ` off the side plane, a hit inside that face's triangle
     * needs `t ≈ δ / (d̂ · n̂)` to stay within the face's own extent `L`,
     * i.e. `|d̂ · n̂| ≳ δ / L`. A tessellated vertical face's normal carries
     * ~`1e-15` relative floating-point error, so a `δ / L` of ~`1e-6`
     * leaves nine orders of margin: a genuinely parallel side face can no
     * longer be hit at all, while a side face that really does lean over
     * the ray (an acute dihedral, where the wall truly pinches out) still
     * registers. Expressing the inset as a fraction of the vertex→centroid
     * distance rather than as an absolute epsilon keeps that margin
     * identical from millimeter jewelry to kilometer site plans — the
     * same scale-invariance rationale as every other relative band here.
     * Used by the wall's facing-faces limit (`OffsetWall.facingWallLimits`);
     * the compositor shell op it was introduced for was deleted 2026-10-02
     * (plan 101 Q12).
     *
     * **Empirical range:** dimensionless. At `1e-6` the sample sits
     * ~`4e-6` world units in from the corner of a 5-unit face — still the
     * corner for every practical purpose, so the guards' conservative
     * lower-bound sampling rationale is preserved.
     *
     * **Migration status:** introduced with the plan-rotated wall-depth
     * fix (ADR-030 SH1/SH2 preflight) as the corner-sample inset.
     */
    shellWallSampleInset: APPROXIMATION_REL, // 1e-6

    /**
     * Raw dot-product threshold for "two unit face normals agree in
     * orientation" in the coplanar-merge family of predicates
     * (`dot > coplanarNormalDot` ⇒ same-side coplanar candidates).
     *
     * Deliberately COARSE (≈ 2.56° of angular slack): in every gate the
     * load-bearing coplanarity verdict is a *distance* test (shared-edge
     * adjacency, or the ADR-080 scale-relative plane-distance gate), and
     * this dot only discriminates same-side vs. opposite-side
     * orientation — for which 0.999 vs. −1 is an ocean of margin. Do
     * not conflate with {@link normalParallelism} (1e-12, a genuine
     * angular coplanarity verdict in `1 − cos θ` form).
     *
     * **Gates:**
     *  - `MergeController.areFacesCoplanar` (KEF coplanar-merge
     *    eligibility).
     *  - `EraseController.facesAreCoplanarFlat` (the erase gesture's
     *    heal-vs-die classification).
     *  - `PlanarClusters.collectCluster` membership (ADR-080 Phase 2) —
     *    MUST agree with the two predicates above, or a routed erase
     *    and its legacy fallback classify the same face pair
     *    differently.
     *
     * **Empirical range:** dimensionless (cos θ). Inline `0.999` in all
     * three sites at consolidation time.
     *
     * **Migration status:** consolidates the inline `0.999` of
     * `MergeController.areFacesCoplanar` /
     * `EraseController.facesAreCoplanarFlat` and ADR-080 Phase 2's
     * `NORMAL_AGREE`.
     */
    coplanarNormalDot: 1 - decades(ANGULAR_RESOLUTION, 3), // 0.999

    /**
     * ADR-026 Phase 6.1 (ruled band retag) — scale-relative linear
     * classification factor for certifying composed Boolean output
     * against the analytic host cylinder. The working tolerance is
     * `max(retagLinearFloor, retagRelativeLinear · extent)` where
     * `extent = max(R, H)` of the host.
     *
     * **Gates:** every linear classification in
     * ruled band retag (rim-plane membership, mouth
     * plane constancy, corner matching, chain collinearity, cap-plane
     * membership).
     *
     * **Empirical range:** manifold-3d emits Float32 vertex positions
     * (~6e-8 relative); Boolean intersection vertices accumulate a few
     * ULPs more. `1e-5` of the model extent absorbs both with two
     * orders of margin while staying far below any feature the gate
     * must distinguish (mouth heights, wall spans).
     */
    retagRelativeLinear: decades(APPROXIMATION_REL, 1), // 1e-5

    /**
     * ADR-026 Phase 6.1 — absolute floor (world units) under the
     * scale-relative retag tolerance, guarding the tiny-model regime
     * where `retagRelativeLinear · extent` would collapse below
     * Float32 representability of the composed positions.
     *
     * **Gates:** the `max()` floor in certify host's tolerance
     * derivation (the live composer's ruled-band re-tag).
     */
    retagLinearFloor: decades(APPROXIMATION_REL, -1) * REFERENCE_SIZE, // 1e-7

    /**
     * ADR-026 Phase 6.1 — minimum angular separation (radians) between
     * window-mouth partition angles on the band. Mouths closer than
     * this (to each other, or to zero width) are ambiguous at composed
     * Float32 precision, so the gate bails to the faceted output.
     *
     * **Empirical range:** dimensionless (radians). Render-grade
     * tessellation pitch is `O(0.1 rad)`; real windows span far more
     * than `1e-3 rad`. Purely a degeneracy guard.
     */
    retagMinAngularGap: decades(ANGULAR_RESOLUTION, 3), // 1e-3

    /**
     * ADR-026 Phase 6.1 — full-circle sweep test for the host's rail
     * arcs (`| |sweepAngle| − 2π | ≤ tol`). Authored monogon circles
     * carry an exact double `2π`; anything else is not the certified
     * cylinder family.
     *
     * **Empirical range:** dimensionless (radians); authored sweeps
     * differ from `2π` by 0 or by design (partial arcs), never by
     * drift, so `1e-9` is pure headroom.
     */
    retagFullCircleSweep: PARAM_RESOLUTION, // 1e-9

    /**
     * ADR-026 Phase 4c (slice 4c-2) — validator rule 15(e): a
     * `developed-arc` SurfaceTrim sits on a self-loop edge iff its sweep
     * is a full turn (`| |sweepAngle| − 2π | ≤ tol`).
     *
     * **Empirical range:** dimensionless (radians). A full-circle decal is
     * authored with an exact double `±2π`; sub-arcs (the deferred 4c-X
     * crossing split) differ by design, never by drift, so `1e-9` (the
     * ADR's stated bound) is pure headroom.
     */
    developedFullSweep: PARAM_RESOLUTION, // 1e-9

    /**
     * ADR-026 Phase 6.1 — axis-alignment classifier for fitted cutter
     * planes: a tunnel wall is "horizontal" when `||n̂·â| − 1| ≤ tol`
     * and "vertical" when `|n̂·â| ≤ tol` (n̂ = fitted wall normal, â =
     * cylinder axis). Anything in between is a tilted cutter → bail.
     *
     * **Empirical range:** dimensionless (`cos θ`). Newell normals
     * fitted over Float32 on-plane vertices drift `O(1e-6)`; `1e-3`
     * gives three orders of margin while rejecting any genuine tilt
     * (`≥ 2.5°` reads as ~4e-2).
     */
    retagAxisAlignment: decades(ANGULAR_RESOLUTION, 3), // 1e-3

    /**
     * Flat-pattern net — how far off an edge, as a fraction of that
     * edge's length, the unwrapper probes to ask "which side of this
     * hinge is the face on?" and to find a point just inside a piece
     * (`analysis/FlatPattern.ts`). It must clear the net's containment
     * band (`RESIDUAL_REL × extent`) by orders of magnitude, so a probe
     * never lands on the boundary it is testing, while staying inside a
     * thin sliver of a face.
     *
     * **Empirical range:** dimensionless (relative to the edge length).
     * `1e-3` leaves three orders of margin over the `1e-6` containment
     * band at unit scale and is still well inside any face whose
     * narrowest width is ≥ 0.2 % of its longest edge.
     */
    flatPatternProbeRel: decades(APPROXIMATION_REL, 3), // 1e-3

    /**
     * Agreement band of the plane-move solve (ADR-101 Phase 1 / ADR-100
     * Option A, `PlaneResolve.ts`). One dimensionless number used three
     * ways at a vertex where face planes meet:
     *
     *  - two unit normals whose `1 − |cos θ|` is under it are ONE plane;
     *  - two plane rates closer than it are the same rate;
     *  - a plane the solved vertex rate misses by more than it (relative
     *    to that plane's rate) is not satisfied, and the vertex is
     *    refused `needs-new-edge`.
     *
     * **Gates:** `solvePlaneVertex`; the coplanar-neighbor test in
     * `OffsetWall.planOffsetWall`.
     *
     * **Empirical range:** dimensionless. `1 − cos θ = 1e-9` is an angle
     * of ≈ 4.5e-5 rad. Exact solves on the test fixtures land within
     * 1e-13 at building scale, four orders inside the band.
     *
     * **Migration status:** introduced by ADR-101 Phase 1.
     */
    planeResolveAgreement: PARAM_RESOLUTION, // 1e-9

    /**
     * `sin² θ` between two planes below which their line of intersection
     * is unstable: the plane-move solve refuses the vertex
     * `ill-conditioned` instead of returning a huge displacement.
     *
     * **Gates:** the two-plane (rank-2) branch of `solvePlaneVertex`.
     *
     * **Empirical range:** dimensionless; `1e-8` is θ ≈ 1e-4 rad. Sits
     * just above {@link planeResolveAgreement}'s same-plane band, so a
     * pair of planes is either merged, refused, or solved.
     *
     * **Migration status:** introduced by ADR-101 Phase 1.
     */
    planeResolveMinSinSq: decades(ANGULAR_RESOLUTION_SQ, 4), // 1e-8

    /**
     * `|det|` of three unit normals below which their point of
     * intersection is unstable (`ill-conditioned`).
     *
     * **Gates:** the three-plane branch of `solvePlaneVertex`.
     *
     * **Empirical range:** dimensionless, in `[0, 1]`. A 1° wedge between
     * two of three otherwise square planes gives ≈ 1.7e-2.
     *
     * **Migration status:** introduced by ADR-101 Phase 1.
     */
    planeResolveMinDet: ANGULAR_RESOLUTION, // 1e-6

    /**
     * `|det|` of the best three unit normals at a vertex below which the
     * normals are treated as lying in one plane (the planes share a line
     * direction: rank 2), and the two-plane solve is used. Between this
     * and {@link planeResolveMinDet} the vertex is `ill-conditioned`.
     *
     * **Gates:** the rank decision in `solvePlaneVertex`.
     *
     * **Empirical range:** dimensionless. Exactly rank-2 fans (a vertex
     * inside an edge, three planes through one line) measure ≤ 1e-16.
     *
     * **Migration status:** introduced by ADR-101 Phase 1.
     */
    planeResolveRankDet: decades(ANGULAR_RESOLUTION, -4), // 1e-10

    /**
     * The fraction of its starting length at which an edge counts as
     * collapsed under a plane move; a face counts as having lost its area
     * at the square of it. These set the ends of the feasible range of a
     * joint offset or a wall.
     *
     * **Gates:** `planeMoveLimits`.
     *
     * **Empirical range:** dimensionless (already scale-relative): the
     * same `1e-6` relative band as {@link shellWallSampleInset}.
     *
     * **Migration status:** introduced by ADR-101 Phase 1.
     */
    planeResolveCollapse: APPROXIMATION_REL, // 1e-6

    /**
     * ADR-100 (bend re-solve) Phase 1 — the conditioning floor of a free
     * face's plane fit. The fit solves a 2 × 2 least-squares system built
     * from the corners that stay, taken about the pinned point in the
     * face's own plane; this is the smallest `det / trace²` of that
     * system (one pinned point), or the smallest share of the corners'
     * spread that lies across the pinned line (two), for the slope to be
     * determined. Under it the corners that stay are (nearly) on one line
     * with the pinned ones, any slope across that line fits equally well,
     * and the Move is refused `ill-conditioned` instead of picking one by
     * rounding.
     *
     * **Gates:** `BendPlaneFit.fitPlaneThroughPinned`.
     *
     * **Empirical range:** dimensionless (a ratio of length⁴ to length⁴,
     * or of length² to length²), in `[0, 1/4]`. A box corner measures
     * ≈ 0.19; the degenerate fixtures measure ≤ 1e-30.
     *
     * **Migration status:** introduced by ADR-100 Phase 1.
     */
    bendResolveFitGap: PARAM_RESOLUTION, // 1e-9

    /**
     * ADR-100 amendment (fold) — relative band for a fold crease.
     *
     * A candidate crease is a diagonal of the flat face only when no other
     * corner lies on it within this fraction of its squared length, and a
     * shorter crease wins a tie only when it is shorter by more than this
     * fraction.
     *
     * **Gates:** `FoldBend.planFold`, `FoldBend.isDiagonal`.
     *
     * **Empirical range:** dimensionless (length² over length²).
     *
     * **Migration status:** introduced by the ADR-100 fold amendment.
     */
    foldCreaseRel: RESOLUTION_REL, // 1e-9

    /**
     * ADR-100 amendment A5 — two breakpoints of a `ruled-chain` face's
     * chains are one when their normalized arc-length parameters differ
     * by no more than this, so the bilinear strips never include one of
     * zero width.
     *
     * **Gates:** `RuledChain.breakpoints`.
     *
     * **Empirical range:** dimensionless (a parameter in `[0, 1]`).
     * Corners shared by both chains' parameterizations, such as a
     * symmetric gable's, agree to round-off (`~1e-16`).
     *
     * **Migration status:** introduced by ADR-100 amendment A5.
     */
    ruledChainBreakpoint: decades(PARAM_RESOLUTION, -3), // 1e-12

    /**
     * ADR-026 §G — a point is ON a by-value rail-pair surface when its
     * distance to the surface is within this fraction of the surface's
     * scale (the diagonal of the rails' sample box).
     *
     * **Gates:** validator rule 21(b) (every boundary vertex of a
     * `trimmed-rail` face); the re-fit's "already on the surface, leave
     * it" test (at a tenth of it) and its restored-arc verification
     * (`TrimmedRailRefit`); the seam tie-break of `projectToRailPair`.
     *
     * **Empirical range:** dimensionless. Snapped cut vertices and rail
     * samples measure `≤ 1e-14` of scale; a facet vertex the snap missed
     * sits a chord's sagitta off, `~1e-3` of scale. Eleven orders apart.
     */
    railSurfaceIncidenceRel: RESOLUTION_REL, // 1e-9

    /**
     * ADR-026 §G — agreement in a rail pair's `(u, v)` parameters: two
     * values within it name the same ruling / the same section, a point
     * within it of a grid abscissa is on that column, and a `v` within it
     * of 0 or 1 is on a rail. The same slack the converter's rim split
     * uses (`COLUMN_CROSSING_EPS`).
     *
     * **Empirical range:** dimensionless (the domain is `[0, 1]²`). The
     * closest-point projection resolves `(u, v)` to `~1e-13`; the finest
     * grid has `≤ 4096` columns (`2.4e-4` apart).
     */
    railSurfaceParam: PARAM_RESOLUTION, // 1e-9

    /**
     * ADR-026 §G — the re-fit reads a plane off each flat face around a
     * cut vertex; two readings within this fraction of the surface's
     * scale (offset) are one plane, and the vertex must lie on each
     * within it.
     *
     * **Empirical range:** dimensionless. A cut vertex is on its cutter's
     * plane to `~1e-12` of scale (it is a plane–edge intersection); the
     * Newell plane of a merged Boolean face is good to `~1e-9`.
     */
    refitNeighborPlaneRel: decades(APPROXIMATION_REL, -1), // 1e-7

    /**
     * ADR-026 §G — convergence of the constrained snap: the snapped
     * vertex lies on each neighboring plane within this fraction of the
     * surface's scale.
     *
     * **Empirical range:** dimensionless. Newton converges
     * quadratically from a start a sagitta away; the residual lands at
     * rounding (`~1e-16` of scale) in 3–4 steps.
     */
    refitSnapResidualRel: decades(RESOLUTION_REL, -4), // 1e-13

    /**
     * ADR-026 §G — two facet vertices are on the same ruling of a closed
     * band when their `u` agree within this (the seam search follows a
     * ruling the facets left).
     *
     * **Empirical range:** dimensionless. Vertices of one ruling agree in
     * `u` to `~1e-12`; adjacent grid rulings are `≥ 1/64` apart.
     */
    refitSameRuling: decades(PARAM_RESOLUTION, 2), // 1e-7

    /**
     * ADR-026 §G — the least stretch of `u`, as a fraction of a full
     * turn, a closed band's seam needs clear of every cut (and a region
     * that does not run round needs clear of itself, to take `u = 0`).
     *
     * **Empirical range:** dimensionless. A workable seam has at least a
     * grid column (`≥ 1/64`) either side; this only rejects a seam ON a
     * cut.
     */
    refitSeamClearance: decades(PARAM_RESOLUTION, 3), // 1e-6

    /**
     * ADR-108 K4 — the step of the central difference that gives a rail's
     * `dC/dt` where it has no closed form: a trim rim (a curve on another
     * surface, `RailTrimRim`), and a rational or general Bézier before the
     * lazy evaluator loads. `t` runs over `[0, 1]`.
     *
     * **Empirical range:** dimensionless. The truncation error is
     * `h²·|C‴|/6` and the rounding error `ε·|C|/h`; at `1e-5` both are near
     * `1e-9` of the curve's size at building scale, far below what a
     * Gauss–Newton step needs (the solution is fixed by the residual, not
     * by the derivative).
     */
    railDerivativeStep: decades(APPROXIMATION_REL, 1), // 1e-5

    /**
     * ADR-026 §G slice 4 — how far past a `trimmed-rail` face the NEAR skin
     * of an Offset sweep's shell stands, as a fraction of the smaller rail
     * radius (`TrimmedRailSweepPlan`). The shell must swallow the face's
     * own facets, which lie up to a chord's sagitta inside the surface, so
     * that nothing of the shell is coincident with the face.
     *
     * **Empirical range:** dimensionless. The Boolean chord sagitta is
     * ≈ 1.2e-3 of the radius; 2e-2 clears it sixteen times over and is
     * still well short of any wall thickness a model carries.
     */
    sweepNearSkinRel: 2 * decades(APPROXIMATION_REL, 4), // 2e-2

    /**
     * ADR-106 (ruled-surface intersection) — two rulings are parallel
     * when the squared sine of the angle between them is under this. The
     * meeting point of two rulings divides by that squared sine, so under
     * it there is no meeting point to report; and a pair of surfaces whose
     * rulings are parallel everywhere takes the cross-section path
     * instead of the `g(u, s) = 0` reduction.
     *
     * **Gates:** `RuledRuledIntersection.meetRulings`, `prepareRuledPair`.
     *
     * **Empirical range:** dimensionless. Two walls extruded along one
     * direction measure `≤ 1e-30`; rulings a thousandth of a degree apart
     * measure `3e-10`.
     *
     * **Migration status:** introduced by ADR-106 Phase 1.
     */
    ruledIntersectionParallelSinSq: decades(ANGULAR_RESOLUTION_SQ, -4), // 1e-16

    /**
     * ADR-106 (ruled-surface intersection) — the smallest sine of the
     * angle at which two surfaces may meet along their shared curve.
     * Under it the curve is ill-conditioned (at a tangency it crosses
     * itself), and the trace is refused `near-tangent` instead of
     * reporting a branch structure that rounding chose.
     *
     * **Gates:** `RuledRuledIntersection.traceRuledIntersection` (every
     * node, and along any span that comes near it), its cross-section
     * path, and the overlap test behind `coincident-surfaces`.
     *
     * **Empirical range:** dimensionless, in `[0, 1]`. About 0.57°. The
     * transversal fixtures measure `≥ 0.14`; equal cylinders on crossing
     * axes reach 0 at their two poles.
     *
     * **Migration status:** introduced by ADR-106 Phase 1.
     */
    ruledIntersectionNearTangentSin: decades(ANGULAR_RESOLUTION, 4), // 1e-2

    /**
     * A composer cutter's cap is kept at least this fraction of the
     * coordinate scale clear of the face it is lifted off or carried past
     * (`OffsetPlan.cutterSpanInAir`), whatever the footprint's size.
     *
     * **Empirical range:** dimensionless. Manifold's positions are
     * float32 (`2⁻²⁴ ≈ 6e-8` of the coordinate); this is ≈ 170 ulps.
     */
    cutterCapMarginRel: decades(APPROXIMATION_REL, 1), // 1e-5

    /**
     * A composer cutter's cap within this fraction of the coordinate
     * scale of a host face's plane lies IN that plane, as far as a
     * float32 Boolean can tell (`OffsetPlan.cutterSpanInAir`).
     *
     * **Empirical range:** dimensionless, ≈ 17 float32 ulps. A floor
     * thinner than this is not kept.
     */
    cutterCapFlushRel: APPROXIMATION_REL, // 1e-6

    /**
     * A pane pushed within this fraction of the
     * depth of the wall it lies on reaches the wall's far side, and plans
     * a cut straight through (`OffsetPlan.planOffset`).
     *
     * **Empirical range:** dimensionless; the depth is an exact ray hit,
     * so the slack only absorbs the typed distance's rounding.
     */
    paneThroughDepthRel: APPROXIMATION_REL, // 1e-6

    /**
     * Two arc rails are coaxial (the §G re-fit
     * takes the ruled face between them) when their normals are parallel
     * within this, and the line between their centers is off the axis by
     * at most this fraction of the larger radius
     * (`OffsetPlan.isRefittableRailWall`).
     *
     * **Empirical range:** dimensionless. Revolved and extruded rails are
     * coaxial to ~1e-15; a tilted band (`GeodesicCircle.tiltedBand`) is
     * off by ~1e-1.
     */
    coaxialRailRel: RESOLUTION_REL, // 1e-9

    /**
     * The wall-depth probe starts this fraction of
     * the pane's coordinate scale off the pane, so its own wall is not hit
     * at the start (`DevelopedDiscBump`'s disc probe); floored at `rayParity`.
     *
     * **Empirical range:** dimensionless, a few float64 ulps of scale.
     */
    paneProbeNudgeRel: RESOLUTION_REL, // 1e-9

    /**
     * ADR-006 addendum ("Sew and trim", part 2) — the slack, as a fraction
     * of the surface's scale, beyond twice a trim curve's own tolerance
     * within which the surface's image of the trim's end is on its
     * half-edge's vertex (`ParametricTrimEval.trimEndTolerance`).
     *
     * **Empirical range:** dimensionless. Imported trims end on their
     * vertices to `~1e-12` of scale when the trim is exact; a trim's own
     * tolerance (the 3D edge's distance from it) dominates otherwise.
     */
    paramTrimEndRel: APPROXIMATION_REL, // 1e-6

    /**
     * ADR-006 addendum — two trim pieces, or two consecutive trims of a
     * loop, meet in `(u, v)` when within this fraction of the surface's
     * domain in each direction (validator rule 27(e)).
     *
     * **Empirical range:** dimensionless. openNURBS joins a trim's
     * segments to `~1e-14` of the domain; a mated trim pair to `~1e-12`.
     */
    paramTrimJoinRel: decades(PARAM_RESOLUTION, 2), // 1e-7

    /**
     * The viewport fill of a flat ruled face (`ViewportFill.flatStripFolds`):
     * the strip folds, and the face is filled flat instead, when its
     * triangles' area facing each way round the face's normal is more than
     * this fraction of the whole. Also the cosine below which two corner
     * normals of a bent quad oppose, so its twist would turn over and it
     * folds instead (`BendResolve.bilinearTurnsOver`, ADR-100 amendment A7).
     *
     * **Empirical range:** dimensionless. A convex flat quad's strip faces
     * one way to rounding (`~1e-16` of its area); a concave quad's folded
     * columns are a few percent of it.
     */
    flatStripFoldRel: APPROXIMATION_REL, // 1e-6

    /**
     * The relative tolerance of a revolved
     * solid's offset profile (`RevolvedHollow`): carriers on one line or
     * circle, corners on the axis, a shell square to the axis, and a
     * sphere or torus piece's push short of its center (`PatchPush`).
     *
     * **Empirical range:** dimensionless, of the profile's scale.
     * Revolved profiles agree to ~1e-15.
     */
    revolvedHollowRel: RESOLUTION_REL, // 1e-9

    /**
     * A determinant or squared distance of an
     * offset-profile corner solve (`RevolvedHollow`) below this is
     * degenerate: the carriers are parallel or concentric.
     *
     * **Empirical range:** dimensionless, near float64 resolution.
     */
    revolvedHollowDegenerate: UNIT_ZERO, // 1e-12

    /**
     * `1 − |cos θ|` below which a host face is parallel to a cutter's
     * cap, so the cap can lie in its plane (`OffsetPlan.cutterSpanInAir`).
     *
     * **Empirical range:** dimensionless. Parallel faces of a solid in a
     * tilted, off-origin frame measure `≤ 1e-13`; `1e-9` is a 4.5e-5 rad
     * cone.
     */
    cutterCapParallel: decades(ANGULAR_RESOLUTION_SQ, 3), // 1e-9

    /**
     * `|cos θ|` between a face's normal and a cutter's sweep below which
     * a sample ray runs ALONG the face and its hit is a graze, not a
     * crossing (`OffsetPlan.cutterSpanInAir`).
     *
     * **Empirical range:** dimensionless. The walls beside a pushed face
     * measure `≤ 1e-13`.
     */
    cutterRayGraze: ANGULAR_RESOLUTION, // 1e-6

    /**
     * Relative gap between the images of an arc's two in-plane basis
     * vectors (their lengths, and their dot over the product of their
     * lengths) below which a transform maps the arc to a circular arc
     * (`CarryTransform.carryArc`). Above it the image is an ellipse and
     * the arc is not carried.
     *
     * **Empirical range:** dimensionless. A rotation or an even scale
     * built by the gizmo measures `≤ 1e-15`; the least uneven scale a
     * typed factor can express (`1.001` along one axis) measures `1e-3`.
     */
    carrySimilarityRel: RESOLUTION_REL, // 1e-9

    /**
     * ADR-108 K2 — width (in a Bézier's own parameter, `[0, 1]`) below
     * which the curve × plane root search stops narrowing a stretch where
     * the signed distance stays within the incidence band without changing
     * sign, and reports the minimum there as one tangent touch
     * (`CurveSurfaceSolve.bernsteinRoots`).
     *
     * **Empirical range:** dimensionless. Around a double root the band
     * where `|f| ≤ tol` is `~√(tol / f″) ≈ 1e-5` wide at `tol = 1e-9` of
     * scale; this splits it into a few dozen pieces, then merges them.
     */
    curveSurfaceTouchWidth: decades(PARAM_RESOLUTION, 3), // 1e-6

    /**
     * ADR-108 K2 — width (in the curve's own parameter) below which the
     * root search stops separating two sign changes: they are one place.
     *
     * **Empirical range:** dimensionless; a few hundred ulps of 1.
     */
    curveSurfaceRootWidth: decades(PARAM_RESOLUTION, -4), // 1e-13

    /**
     * ADR-108 K2 — a quantity that is zero for degenerate input, measured
     * relative to its natural size: the quadratic coefficient of a line
     * against a cylinder or cone (`|A| / |D|²`, a line along a generator),
     * its linear coefficient, and a ray's `|d̂ · n|` against a plane (a ray
     * in the plane's direction). Below it the closed form takes its
     * degenerate branch.
     *
     * **Empirical range:** dimensionless. Exactly degenerate input
     * measures `≤ 1e-16`; a line one microradian off a generator
     * measures `1e-12`.
     */
    curveSurfaceDegenerateRel: decades(UNIT_ZERO, -2), // 1e-14

    /**
     * ADR-108 K2 — two transversal curve × surface points closer than
     * this fraction of the larger entity's extent are one point.
     *
     * **Empirical range:** dimensionless. One point found from two seeds
     * agrees to `~1e-15` of scale.
     */
    curveSurfacePointMergeRel: decades(APPROXIMATION_REL, -1), // 1e-7

    /**
     * ADR-108 K2 — two TANGENT points closer than this fraction of the
     * extent are one. Along a tangential contact the place is known only
     * to `√tol` (`~3e-5` of scale at the default band).
     *
     * **Empirical range:** dimensionless; `3e-5` measured, `1e-4` kept.
     */
    curveSurfaceTangentMergeRel: decades(APPROXIMATION_REL, 2), // 1e-4

    /**
     * ADR-108 K4 — how far, as a fraction of its scale, a grid-kind face
     * (bicubic patch, NURBS, tangent developable) cut into flat cells for a
     * BSP Boolean may sag off its surface. A cut vertex the Boolean leaves
     * on a cell is that close to the surface; the §G re-fit reaches
     * `5e-3` of it.
     *
     * **Empirical range:** dimensionless; the dome fixtures need 8–24 cells
     * a side at this value.
     */
    gridBooleanDeviationRel: decades(APPROXIMATION_REL, 3), // 1e-3

    /**
     * How far, as a fraction of its surface's scale, the cells a
     * `trimmed-patch` face's area is integrated on may sag off the surface
     * (`TrimmedPatch.ts`, `surfaceArea`); its loop edges take the same
     * fraction of their own span when that is finer. The area is the exact
     * surface element integrated by quadrature over those cells, so its
     * relative error follows the cells' size relative to the surface, not
     * their size in model units. The absolute budget this replaced (the
     * render deviation over 16) cut a building-scale patch into the
     * 128-a-side cap and took over a second per face.
     *
     * **Empirical range:** dimensionless. On the E7 fixtures
     * (`Imprint.gridPatch.test.ts`, surface scale 3.5–10) `1e-4` moves the
     * area by at most 3e-12 of itself from the absolute budget's, and a revolved
     * sphere's eight patches sum to `4πR²` within 2e-15; `3e-4` moves it by
     * 5e-10, half the 1e-9 the tests hold the pieces' sum to. A patch 25
     * times larger is cut into as many cells as at unit scale.
     */
    gridAreaDeviationRel: decades(APPROXIMATION_REL, 2), // 1e-4

    /**
     * ADR-108 K2 — two resolutions of a subdivision (or of the ruling
     * equation's sampling) agree when every point of one is within this
     * fraction of the extent of a point of the other.
     *
     * **Empirical range:** dimensionless. Converged points agree to
     * `~1e-15` of scale; a point missed at one resolution is `O(1)` away.
     */
    curveSurfaceAgreementRel: APPROXIMATION_REL, // 1e-6

    /**
     * ADR-108 K2 — the first Levenberg–Marquardt damping (relative to the
     * Jacobian's diagonal) tried when a Newton step on `C(t) − S(u, v)`
     * does not reduce the residual; it is multiplied by 10 until one does,
     * and dropped back to plain Newton below its square.
     *
     * **Empirical range:** dimensionless; the singular cases (a tangency,
     * a curve lying in the surface) settle within a few multiplications.
     */
    curveSurfaceDamping: APPROXIMATION_REL, // 1e-6

    /**
     * ADR-108 K3.1 — a plane through a right circular cone cuts a
     * parabola when it is parallel to a generator: `e² = k²·(a² + b²)`,
     * with `e = n·axis`, `k` the radius slope and `(a, b)` the plane
     * normal's components across the axis. The section is written as an
     * ellipse only when `e² − k²(a² + b²)` exceeds this fraction of
     * `e² + k²(a² + b²)`; within the band either side it is a parabola, and
     * below it a hyperbola (both as rational quadratic Béziers, which are
     * exact for every conic, so the band decides the label and the
     * conditioning, not the geometry).
     *
     * **Empirical range:** dimensionless. A plane built parallel to a
     * generator and carried through a rotated, off-origin frame measures
     * `≤ 1e-15`; a plane one microradian off measures `~1e-6`.
     */
    planeSectionParabolaRel: RESOLUTION_REL, // 1e-9

    /**
     * The band of a curved edge's own parameter (`t ∈ [0, 1]`) at each
     * end inside which a point counts as the END of the edge, not a point
     * of its interior: `splitEdge` splits a Bezier or a surface trim no
     * closer to an end than this, and the on-curve tests
     * (`CurvedEdgeGeometry`) leave such a point to the vertex there.
     *
     * **Empirical range:** dimensionless. The same value the arc split
     * has always clamped its parameter with; a split that close to an end
     * would leave a piece `1e-6` of the edge long.
     */
    curveSplitParamInset: decades(PARAM_RESOLUTION, 3), // 1e-6

    /**
     * ADR-108 K7 — the band, as a fraction of a curve's scale, inside
     * which a point handed to the imprint (a crossing's vertex, an end the
     * caller already placed) IS the end of a sliced `surface-intersection`
     * chart: the end node's parameters are then read off both surfaces at
     * that point, so the chart starts and ends exactly at its vertices.
     *
     * **Empirical range:** dimensionless. The slice's solved node and the
     * caller's point agree to the parameter search's resolution (a golden
     * section on the distance, ~1e-8 of the scale); a point farther than
     * this is a different point and is not snapped to.
     */
    imprintEndSnapRel: APPROXIMATION_REL, // 1e-6

    /**
     * ADR-107 D5 — an ellipse is written as a circular arc when its two
     * conjugate semi-diameters `U`, `V` are equal and perpendicular to
     * within this fraction: `||U| − |V|| ≤ ε·max(|U|, |V|)` and
     * `|U·V| ≤ ε·|U|·|V|`. The curve moves by at most `ε·r` when it is
     * rewritten, and its parameter not at all.
     *
     * **Empirical range:** dimensionless. A circle scaled by 3 along one
     * axis and then by 1/3 measures `≤ 4e-16`; the least uneven scale a
     * typed factor can express (`1.001`) measures `1e-3`.
     */
    ellipseRoundRel: UNIT_ZERO, // 1e-12

    /**
     * ADR-107 D1 — an ellipse whose semi-diameters span less than this
     * fraction of the parallelogram they could span
     * (`|U × V| ≤ ε·|U|·|V|`) has collapsed onto a segment: the map that
     * made it flattened its plane. The carry refuses such an image and
     * the validator reports one.
     *
     * **Empirical range:** dimensionless. An ellipse with axis ratio
     * `1e-6` measures `1e-6`; a scale by 0 along an in-plane axis
     * measures `0`.
     */
    ellipseCollapseRel: decades(ANGULAR_RESOLUTION, -3), // 1e-9

    /**
     * ADR-107 — an elliptic edge or guide whose `|sweepAngle|` is within
     * this of `2π` is a whole ellipse (`|sweepAngle| ≥ 2π − tol`).
     *
     * **Empirical range:** dimensionless (radians). A whole ellipse is
     * written with an exact double `±2π`; a carried one keeps it, so
     * `1e-9` is headroom, as for `developedFullSweep`.
     */
    ellipseFullSweep: PARAM_RESOLUTION, // 1e-9

    /**
     * ADR-107 slice 7 — the chord deviation, as a fraction of the major
     * semi-axis, of the ring `EllipseDraw` samples to test a whole ellipse
     * for room inside a face (at least 64 segments either way).
     *
     * **Empirical range:** dimensionless. The ring only places the test;
     * the edge drawn is the exact ellipse.
     */
    ellipseRoomRingRel: decades(APPROXIMATION_REL, 3), // 1e-3

    /**
     * ADR-108 K9 row 4 — two vertices of different shells are at ONE
     * position (a box placed exactly on another's corners) when they are
     * within this fraction of the coordinate scale (`max(1, |p|)`) of each
     * other. Read by `CoincidentVertices.ts` to choose which of them a
     * drawn line uses.
     *
     * **Empirical range:** dimensionless. The shell builders place such
     * corners at bitwise-equal or one-ulp-apart positions (`< 1e-15`
     * relative); vertices a user drew apart, even inside the weld band
     * (`ExactTopologyScaleFuzz`'s 4e-5 wire), are many orders further.
     */
    coincidentVertexRel: decades(RESOLUTION_REL, -3), // 1e-12

    /**
     * ADR-108 K9 row 3 — a solid-edge fillet's end face is SQUARE to the
     * edge when each of its two edges at the corner runs perpendicular to
     * the filleted edge to within this sine: `|e × m| ≤ ε` for the unit
     * end-face edge `e` and the unit in-face perpendicular `m`. Square, the
     * section of the fillet's cylinder in the end face is the circle the
     * fillet builds, off the end face's plane by at most `ε·s` (`s` the
     * setback). Past it the section is an ellipse (ADR-107 slice 2).
     *
     * **Empirical range:** dimensionless. A box or a prism in a rotated
     * frame at building scale measures `≤ 1e-14`; a wall drawn 0.001°
     * off square measures `1.7e-5`.
     */
    solidFilletSquareSin: decades(ANGULAR_RESOLUTION, -3), // 1e-9

    /**
     * ADR-108 D7 — the geodesic circle's certified integration error, as a
     * fraction of the host's size (its rails' AABB diagonal). The ring is
     * shot from the center with classical RK4; the step count doubles
     * until two successive counts put every probe ray's end within this
     * fraction of the scale of each other (Richardson: the finer count is
     * then ~16× inside it). Rails with analytic derivatives (arcs, lines).
     *
     * **Empirical range:** dimensionless. Measured (2026-10-14): the hypar
     * `z = xy` over `[−2, 2]²` at `r = 1` certifies at 128 steps with an
     * estimated error of 3e-12 of its size; a general twisted quad and a
     * band between tilted circles (also at building scale) at 16–32 steps,
     * 1e-12 to 6e-12 of theirs.
     */
    geodesicRingRel: decades(RESOLUTION_REL, -1), // 1e-10

    /**
     * ADR-108 D7 — {@link geodesicRingRel} for rails whose second
     * derivatives are finite differences of the rail sampler (Bézier
     * rails): their rounding (`~ε/h²`, about `1e-8` of the scale) sets the
     * floor, so the certificate asks for less.
     *
     * **Empirical range:** dimensionless. Set from the finite-difference
     * floor. A sheet lofted between two twisted cubic Béziers, in three
     * frames, puts its ring at geodesic distance `r` to better than 1e-6
     * of `r` (`GeodesicCircle.test.ts`).
     */
    geodesicRingSampledRel: decades(APPROXIMATION_REL, -1), // 1e-7

    /**
     * ADR-108 D7 — the geodesic metric is degenerate (the surface has no
     * tangent plane: rulings cross, a ruling collapses) where
     * `EG − F² ≤ ε·(E·G)`, the squared sine of the angle between `S_u` and
     * `S_v`. A ray that meets such a point is refused.
     *
     * **Empirical range:** dimensionless. Far below every surface the tests
     * build (the hypar `z = xy` over `[−2, 2]²` measures `sin² ≥ 0.36`); it
     * fires only where the rulings really cross.
     */
    geodesicMetricSinSq: ANGULAR_RESOLUTION_SQ, // 1e-12

    /**
     * ADR-108 D7 — the inverse map (the Circle tool's radius under the
     * cursor) stops Newton when the ray's end is within this of the target
     * in `(u, v)` (the domain is `[0, 1]²`), scaled up by the size of `u`
     * on an unwrapped closed band.
     *
     * **Empirical range:** dimensionless. Newton converges quadratically to
     * ~1e-15 from the tangent-plane guess on every fixture; the distance it
     * returns then agrees with the ring's radius to 1e-9 of `r`.
     */
    geodesicLogParam: decades(PARAM_RESOLUTION, -3), // 1e-12

    /**
     * ADR-108 D7 — the density at which a geodesic ring is checked for an
     * embedded disc (simple, inside the domain, clear of its copy), as a
     * fraction of its radius: every chord within this of the ring.
     *
     * **Empirical range:** dimensionless. About 100–300 ring samples on
     * every fixture; the checks are `O(n²)` in them.
     */
    geodesicRingCheckRel: decades(APPROXIMATION_REL, 3), // 1e-3

    /**
     * ADR-108 D7 — the geodesic circle through three points (the Arc tools
     * on a wall that does not unroll) has no center when the three unit
     * directions it leaves its center in are nearly the same: Newton's
     * Jacobian determinant `(t₀ − t₁) × (t₀ − t₂)` (of unit directions, so
     * dimensionless) is below this.
     *
     * **Empirical range:** dimensionless. It is `θ³/8` for three points
     * evenly spread over an arc of `θ` radians (1e-4 at 0.1 rad), so far
     * above this for any arc a person draws; set at the double-precision
     * floor of a cross product of unit vectors.
     */
    geodesicThreePointDet: UNIT_ZERO, // 1e-12

    /**
     * Decision 2026-10-14 — a loop closed on an edge that already has
     * two faces becomes a separate sheet (`SheetOnSharedEdge.ts`). Two
     * unit directions (edges, normals) are PARALLEL there when
     * `1 − |a · b|` is below this, and a loop is held to its plane by this
     * fraction of the coordinate scale where the weld band is smaller.
     *
     * **Empirical range:** dimensionless. Rectangles drawn in rotated and
     * tilted frames at building scale measure `≤ 1e-14`; the nearest
     * deliberately different direction in the tests (a fin 2° out of a
     * face) is `6e-4`.
     */
    sheetParallel: decades(ANGULAR_RESOLUTION_SQ, 3), // 1e-9

    /**
     * Decision 2026-10-14 — how far into a face, as a fraction of a
     * sheet loop's size, `SheetOnSharedEdge.ts` probes to tell whether the
     * loop goes round a face lying in its plane.
     *
     * **Empirical range:** dimensionless; any value well inside the face
     * and well outside rounding works (the faces probed are at least a
     * few percent of the loop's size).
     */
    sheetInsideProbeRel: decades(APPROXIMATION_REL, 2), // 1e-4

    /**
     * ADR-110 phase 3 — two faces on one edge are at the same angle about
     * it (a tie the radial order cannot break) when the angle between
     * their tangents normal to the edge, in radians, is below this.
     * `RadialEdgeOps.ts` refuses to insert a use at a tied angle and
     * validator rule 29 reports a stored ring whose members are not in
     * angular order.
     *
     * **Empirical range:** dimensionless (radians). The fixtures' nearest
     * distinct faces are a fin 20° off a box face (0.35 rad); faces at
     * one angle (an overlap) measure below `1e-12`.
     */
    radialAngleTie: PARAM_RESOLUTION, // 1e-9

    /**
     * ADR-110 phase 3 — `addEdgeUse` joins a use onto an edge when its
     * ends and its curve lie on the edge's within this fraction of the
     * edge's join scale (`TouchBand.joinScale`: `max(1, length)`).
     *
     * **Empirical range:** dimensionless. A sheet drawn on a box edge has
     * its corners at bitwise-equal positions (the interim build copies
     * them); a circle drawn at the same center, radius and seam agrees to
     * `< 1e-14` relative.
     */
    radialJoinRel: RESOLUTION_REL, // 1e-9

    /**
     * ADR-026 4c-X — the central-difference step, in `(u, v)` (the domain
     * is `[0, 1]²`), of the partials Gauss–Newton uses to put a point's
     * `(u, v)` on a wall to rounding (`DevelopedArcSplit.polishOntoHost`).
     * The residual is evaluated exactly, so the partials' error (about
     * `h²` of the wall's curvature) only slows the last iteration.
     *
     * **Empirical range:** dimensionless. Points on cylinders, cones and an
     * oblique cylinder (axis-aligned, rotated off-origin, building scale)
     * settle to within 1e-14 of the wall's size in two or three steps.
     */
    developedPolishStep: decades(PARAM_RESOLUTION, 3), // 1e-6

    /**
     * ADR-091 band 4 — a vertex a derivation places (a revolved ring, a
     * Loft's resampled point) is where the derivation says when within
     * this fraction of the derivation's extent; a vertex moved by less is
     * not moved (`RevolutionRecord.ts`, `LoftResample.ts`).
     *
     * **Empirical range:** dimensionless. The kernel places ring vertices
     * by a rotation matrix, good to `~1e-15` of scale; a deliberate edit
     * is at least a snap step, `~1e-4` of a model.
     */
    derivedFollowRel: decades(APPROXIMATION_REL, -1), // 1e-7

    /**
     * ADR-118 — the on band of the exact point-in-solid test
     * (`ExactSolidClassify.ts`), as a fraction of the shell's extent: a
     * point this close to a face is `'on'`, and a ray crossing this close
     * to a face's edge or vertex, or at the point itself, is degenerate
     * and the next direction is cast. Also the least clearance of an
     * interior sample point, as a fraction of the face's extent.
     *
     * **Empirical range:** dimensionless. Crossings are solved to rounding
     * (`~1e-15` of scale) against the faces' own evaluators, and their
     * `(u, v)` to `curveSurfaceAgreementRel`; points one part in 1e-5 off a
     * face classify as in or out on a cube, cylinder, sphere, torus and
     * dome (`ExactSolidClassify.test.ts`).
     */
    solidClassifyRel: decades(APPROXIMATION_REL, -1), // 1e-7

    /**
     * ADR-091 band 4 — the least distance, world units, at which a ring
     * vertex is looked up where the revolve put it.
     *
     * **Empirical range:** world units; the weld tolerance's order.
     */
    derivedLookupFloor: APPROXIMATION_REL * REFERENCE_SIZE, // 1e-6

    /**
     * ADR-091 band 4 — the polar factor of a cross-covariance (the
     * rotation a carried revolution took) is iterated until no entry
     * changes by more than this; a covariance whose determinant is below
     * its square root's square is too flat to fix a rotation.
     *
     * **Empirical range:** dimensionless; Newton's polar iteration
     * converges quadratically to rounding (`~1e-16`) in 5–8 steps.
     */
    polarIterationConvergence: decades(UNIT_ZERO, -2), // 1e-14

    /**
     * ADR-004 Phase 3 — the residual capacity below which an arc of the
     * grain labeling's flow graph counts as saturated, and the least
     * energy change ICM and annealing act on (`BinaryLabeling.ts`). The
     * energies are sums of angles in radians, `O(1)` per shared edge.
     *
     * **Empirical range:** dimensionless (radians). Costs on the bench
     * meshes are `≥ 1e-4` where they differ at all; Dinic's float
     * residues sit at `~1e-15` per augmentation.
     */
    grainCutResidual: UNIT_ZERO, // 1e-12

    /**
     * ADR-004 Phase 3 — what flipping a face that is not pinned costs the
     * global grain labeling, in radians of misalignment: a face changes
     * only when the change improves the alignment by more than this. It
     * breaks the tie between a labeling and its everywhere-flipped twin
     * (equal cost on a regular grid) toward the faces as they are.
     *
     * **Empirical range:** dimensionless (radians). Far below a
     * misalignment a person sees (a degree is 1.7e-2) and far above
     * `grainCutResidual`.
     */
    grainFlipPenalty: ANGULAR_RESOLUTION, // 1e-6

    /**
     * ADR-026 Phase 2(b) — the relative back-off below a measured wall
     * depth: a push of `|distance| ≥ wallDepth · (1 − wallDepthBackoffRel)`
     * routes to the through-cut, so a push within a hair of the far wall
     * never leaves a zero-thickness sliver.
     *
     * **Gates:** `SubRegionExtrude`'s bump-vs-through-cut dispatch and
     * `DevelopedDiscBump`'s two wall-depth tests (the lazy developed-arc
     * chunk), which held the same value as separate module constants.
     *
     * **Empirical range:** dimensionless (a fraction of the measured
     * depth). Absorbs the raycast hit-distance noise over a tessellated
     * opposite wall while keeping the whole sub-thickness bump range.
     *
     * **Migration:** consolidates the two `WALL_DEPTH_REL_TOL = 1e-6`
     * module constants; both names stay as aliases of this entry.
     */
    wallDepthBackoffRel: APPROXIMATION_REL, // 1e-6
} as const);

/**
 * Type for all defined tolerance keys; derived from {@link TOLERANCES}.
 *
 * @internal
 */
export type ToleranceKey = keyof typeof TOLERANCES;

/**
 * The physical dimension of a tolerance bucket (ADR-083 D1). Governs whether
 * ADR-083 D2 scale-derivation applies:
 *  - `'none'`   — dimensionless (a ratio, `cos θ`, `sin θ`, a normalized
 *                 residual, or a relative fraction). Correctly an absolute
 *                 constant; it is NOT scale-derived.
 *  - `'length'` — a length `[L]`. Scale-derived as `k · L`.
 *  - `'area'`   — an area `[L²]` (compared against a SQUARED magnitude,
 *                 e.g. `Vector3.lengthSq` / `distanceToSquared`). Scaled as
 *                 `k · L²`.
 *  - `'volume'` — a volume `[L³]`. Scaled as `k · L³`.
 *  - `'mixed'`  — OVERLOADED: the same constant gates decisions at more than
 *                 one dimension across its call sites (e.g. applied to both
 *                 normalized and un-normalized vectors). It CANNOT be scaled
 *                 wholesale — the bucket must be SPLIT per call site before
 *                 ADR-083 D2 can apply. This is the "disguised-dimensional"
 *                 hazard ADR-083 D1 calls out; `'mixed'` is how the table
 *                 records it (a refinement of D1's original
 *                 `none|length|area|volume` vocabulary).
 *
 * Stated by `describeToleranceModel()`, and enforced: each entry's value
 * carries `REFERENCE_SIZE` (`./tolerances/basis.ts`) to the power of its
 * dimension, and `KernelTolerances.test.ts` loads the table with that
 * size doubled and checks every value scales by `2^power` (`'none'` and
 * `'mixed'` by 1). ADR-083 Phase 1 reads it to decide which buckets route
 * through the operand-first `scaleFor` deriver
 * ({@link file://./ScaleRelativeTolerance.ts}) and which stay constant.
 * @internal
 */
export type ToleranceDimension = 'none' | 'length' | 'area' | 'volume' | 'mixed';

/**
 * Per-bucket dimension classification (ADR-083 D1). Compile-time exhaustive
 * (a `Record` over every {@link ToleranceKey}); the runtime freeze + the
 * completeness test in `KernelTolerances.test.ts` guard against `as any`
 * drift when a bucket is added.
 *
 * The audit's actionable output: the cleanly-dimensional entries (`length` /
 * `area` / `volume`) are scale-derivable as-is in Phase 1; the lone `'mixed'`
 * (`zeroVectorLength`) must be split per call site first; everything else is
 * genuinely dimensionless and stays constant. `booleanTessellationChord` is
 * dimensionally a length but is a FIDELITY knob owned by ADR-036/041 — Phase 1
 * excludes it from scale-derivation despite the tag.
 * @internal
 */
export const TOLERANCE_DIMENSIONS: Readonly<Record<ToleranceKey, ToleranceDimension>> =
    Object.freeze({
        // OVERLOADED: the `Vector3.length()` degeneracy gate is applied to
        // BOTH normalized vectors (dimensionless) and un-normalized cross
        // products / first-form areas (`[L]` or `[L²]`). The canonical
        // disguised-dimensional case — split per call site before scaling.
        zeroVectorLength: 'mixed',
        // dot of two UNIT vectors (`cos θ` drift) — dimensionless.
        arcOrthonormality: 'none',
        // rational weight / weighted-sum denominator — dimensionless.
        minWeight: 'none',
        // `|triple| / L³` — explicitly scale-invariant (ADR-041).
        developability: 'none',
        // ruling-vector magnitude, valid rulings `O(L)` — a length.
        minRulingMagnitude: 'length',
        // extrude depth / drag-seed distance — a length.
        minExtrudeDistance: 'length',
        // signed volume of a closed mesh, `O(L³)`.
        signedVolume: 'volume',
        // ray-parity / per-crossing FP-error budget — a dimensionless
        // classification tolerance, not a length (retirement-scheduled, ADR-041).
        rayParity: 'none',
        // perpendicular distance of a corner from the fitted plane — a length.
        // (One of ADR-083 D3's face-planarity decision targets.)
        facePlanarity: 'length',
        // chord-error deviation — a length; but a FIDELITY knob owned by
        // ADR-036/041, NOT scale-derived by ADR-083 (scope note above).
        booleanTessellationChord: 'length',
        // `sin θ = |cross| / (|a|·|b|)` — dimensionless.
        sinThetaDegeneracy: 'none',
        // `1 − |cos θ|` — dimensionless.
        normalParallelism: 'none',
        // `1 − |cos θ|` / small-angle radian — dimensionless.
        tangentParallelism: 'none',
        // compared against `lengthSq` — an area `[L²]`.
        inPlaneProjectionLengthSq: 'area',
        // compared against `distanceToSquared` — an area `[L²]`.
        coincidentPathVertexLengthSq: 'area',
        // fraction of wall thickness — dimensionless (already scale-relative).
        // fraction of the vertex→centroid distance — dimensionless.
        shellWallSampleInset: 'none',
        // raw dot of unit normals (`cos θ`) — dimensionless.
        coplanarNormalDot: 'none',
        // relative fraction of host extent — dimensionless by definition.
        retagRelativeLinear: 'none',
        // absolute floor under the scale-relative retag tolerance — a length.
        retagLinearFloor: 'length',
        // angular separation in radians — dimensionless.
        retagMinAngularGap: 'none',
        // sweep-angle residual in radians — dimensionless.
        retagFullCircleSweep: 'none',
        developedFullSweep: 'none',
        // `cos θ` classifier residual — dimensionless.
        retagAxisAlignment: 'none',
        // probe offset as a fraction of an edge's length — dimensionless.
        flatPatternProbeRel: 'none',
        // `1 − |cos θ|`, a rate difference, a relative residual — dimensionless.
        planeResolveAgreement: 'none',
        // `sin² θ` — dimensionless.
        planeResolveMinSinSq: 'none',
        // triple product of unit normals — dimensionless.
        planeResolveMinDet: 'none',
        planeResolveRankDet: 'none',
        // fraction of an edge's own length — dimensionless.
        planeResolveCollapse: 'none',
        // `det / trace²` of a 2 × 2 normal matrix — dimensionless.
        bendResolveFitGap: 'none',
        // fractions of a rail-pair surface's scale — dimensionless.
        railSurfaceIncidenceRel: 'none',
        refitNeighborPlaneRel: 'none',
        refitSnapResidualRel: 'none',
        // `(u, v)` parameter agreement on `[0, 1]²` — dimensionless.
        railSurfaceParam: 'none',
        refitSameRuling: 'none',
        refitSeamClearance: 'none',
        railDerivativeStep: 'none',
        sweepNearSkinRel: 'none',
        // `sin² θ` and `sin θ` — dimensionless.
        ruledIntersectionParallelSinSq: 'none',
        ruledIntersectionNearTangentSin: 'none',
        // fractions of the coordinate scale — dimensionless.
        cutterCapMarginRel: 'none',
        cutterCapFlushRel: 'none',
        paneThroughDepthRel: 'none',
        coaxialRailRel: 'none',
        paneProbeNudgeRel: 'none',
        paramTrimEndRel: 'none',
        paramTrimJoinRel: 'none',
        flatStripFoldRel: 'none',
        revolvedHollowRel: 'none',
        revolvedHollowDegenerate: 'none',
        // `1 − |cos θ|` and `|cos θ|` — dimensionless.
        cutterCapParallel: 'none',
        cutterRayGraze: 'none',
        // relative length gap / `cos θ` of two image vectors — dimensionless.
        carrySimilarityRel: 'none',
        // ADR-108 K2 — parameter widths, relative ratios and a damping factor.
        curveSurfaceTouchWidth: 'none',
        curveSurfaceRootWidth: 'none',
        curveSurfaceDegenerateRel: 'none',
        curveSurfacePointMergeRel: 'none',
        curveSurfaceTangentMergeRel: 'none',
        // ADR-108 K4 — a fraction of a surface's scale, dimensionless.
        gridBooleanDeviationRel: 'none',
        gridAreaDeviationRel: 'none',
        curveSurfaceAgreementRel: 'none',
        curveSurfaceDamping: 'none',
        // ADR-108 K3.1 — a relative discriminant, dimensionless.
        planeSectionParabolaRel: 'none',

        // a curve parameter in [0, 1] — dimensionless.
        curveSplitParamInset: 'none',
        // ADR-108 K7 — a fraction of a curve's scale, dimensionless.
        imprintEndSnapRel: 'none',
        // ADR-107 — relative length gaps and a normalized cross product.
        ellipseRoundRel: 'none',
        ellipseCollapseRel: 'none',
        ellipseFullSweep: 'none',
        ellipseRoomRingRel: 'none',
        // ADR-108 K9 row 4 — a relative distance, dimensionless.
        coincidentVertexRel: 'none',
        // sine of the angle between two unit vectors — dimensionless.
        solidFilletSquareSin: 'none',
        // ADR-108 D7 — fractions of a scale and a squared sine, dimensionless.
        geodesicRingRel: 'none',
        geodesicRingSampledRel: 'none',
        geodesicMetricSinSq: 'none',
        geodesicLogParam: 'none',
        geodesicRingCheckRel: 'none',
        geodesicThreePointDet: 'none',
        // Decision 2026-10-14 — a parallelism sine and a relative probe.
        sheetParallel: 'none',
        sheetInsideProbeRel: 'none',
        // ADR-110 phase 3 — an angle in radians and a relative distance.
        radialAngleTie: 'none',
        radialJoinRel: 'none',
        // ADR-026 4c-X — a step in `(u, v)`, dimensionless.
        developedPolishStep: 'none',
        // ADR-091 band 4 — a fraction of extent, a length, a ratio.
        derivedFollowRel: 'none',
        // ADR-118 — a fraction of the shell's or face's extent, dimensionless.
        solidClassifyRel: 'none',
        derivedLookupFloor: 'length',
        polarIterationConvergence: 'none',
        // ADR-004 Phase 3 — energies in radians, dimensionless.
        grainCutResidual: 'none',
        grainFlipPenalty: 'none',
        foldCreaseRel: 'none',
        ruledChainBreakpoint: 'none',
        // ADR-026 Phase 2(b) — a fraction of a wall depth, dimensionless.
        wallDepthBackoffRel: 'none',
    } as const);
