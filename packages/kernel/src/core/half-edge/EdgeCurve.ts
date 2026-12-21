import { Vector3 } from '../math/linear';
import { isArcBasisOrthonormal, normalizeArcBasis } from './ArcBasis';
import type { Face } from './HalfEdgeMesh';
import type { RailCurveValue, RailPairValue, RailTrimRim } from '../math/RailPairSurface';
import { gridSurfaceFromJSON, gridSurfaceToJSON, isGridSurfaceJSON, nurbsSurfaceFromJSON, nurbsSurfaceToJSON, readNested } from './GridSurfaceJSON';
import { sharedGridJSON } from './GridSurfaceTwins';
import type { FaceSurfaceJSON, NurbsSurfaceFaceSurfaceJSON, NurbsSurfaceBicubicFaceSurface, NurbsSurfaceFaceSurface, RationalBezierBicubicPatchFaceSurface, TangentDevelopableFaceSurface } from './FaceSurface';
import { TOLERANCES } from '../math/KernelTolerances';
// The arc basis helpers moved to `ArcBasis.ts`; re-exported for their importers.
export { ARC_BASIS_FIXED_POINT_EPS, isArcBasisOrthonormal, normalizeArcBasis } from './ArcBasis';

/**
 * Parametric circular arc in an arbitrary 3D plane.
 *
 * Parameter t in [0, 1] maps to [startAngle, startAngle + sweepAngle].
 *
 * Local coordinate frame:
 *   - normal: unit vector perpendicular to the arc plane
 *   - refAxis: unit vector from center to the point at t=0
 *   - binormal = cross(normal, refAxis)
 *
 * Point at parameter t:
 *   angle = startAngle + t * sweepAngle
 *   P(t) = center + radius * (cos(angle) * refAxis + sin(angle) * binormal)
 *
 * **Invariants** (enforced by {@link normalizeArcBasis} on every
 * construction / deserialization / mutation path, and checked by
 * validator rule 19 to `TOLERANCES.arcOrthonormality`):
 *   - `|normal| = |refAxis| = 1`
 *   - `normal · refAxis = 0`
 *
 * Floating-point composition of transforms can drift these invariants;
 * sampling via `cos(θ)·refAxis + sin(θ)·(normal × refAxis)` amplifies
 * orthogonality drift, so the
 * normalization helper must be called at every mutation point.
 *
 * Convention: The half-edge from origin vertex to destination vertex
 * traverses t from 0 to 1. The twin traverses t from 1 to 0.
 * Both half-edges in a pair share the SAME ArcCurve object reference.
 * @internal
 */
export interface ArcCurve {
    /** Marks a circular arc. */ readonly type: 'arc';
    /** The center of the arc's circle. */ readonly center: Vector3;
    /** The unit normal to the arc's plane. */ readonly normal: Vector3;
    /** The radius. */ readonly radius: number;
    /** The angle at `t = 0`, in radians, measured from `refAxis`. */ readonly startAngle: number;
    /** The signed angle swept, in radians. `t = 1` is at `startAngle + sweepAngle`. */ readonly sweepAngle: number;
    /** The unit vector from the center toward the arc's start. */ readonly refAxis: Vector3;
}


/**
 * ADR-107 — an elliptical arc in an arbitrary 3D plane: the image of a
 * circular arc under an affine map.
 *
 * `P(θ) = center + cos θ · axisU + sin θ · axisV`, with
 * `θ = startAngle + t · sweepAngle` for `t ∈ [0, 1]`.
 *
 * `axisU` and `axisV` are **conjugate semi-diameters**: the vectors from
 * the center to the points at `θ = 0` and `θ = π/2`. Neither is a unit
 * vector, and they need not be perpendicular (ADR-107 D2: the kernel
 * keeps the pair it was given; the principal axes are derived by
 * `EllipseMath.ellipsePrincipalForm` when a consumer wants them).
 *
 * - **A circular arc is the special case** `axisU = r · refAxis`,
 *   `axisV = r · (normal × refAxis)`, with the same angles.
 * - **The plane's normal is derived**, `N = U × V / |U × V|`; nothing is
 *   stored that could drift out of orthonormality.
 * - **`θ` is not the angle at the center.** It is the parameter the
 *   source circle had: equal steps of `θ` are equal steps round that
 *   circle, not equal lengths on the ellipse.
 * - **A full ellipse** (`|sweepAngle| = 2π`) is one self-loop edge on one
 *   vertex, as a circle is.
 * - **A round ellipse is written as an arc** (ADR-107 D5, ruling N1):
 *   every kernel write goes through `EllipseMath.normalizeConic`.
 *
 * Convention (the arc's): the half-edge from origin to destination walks
 * `t` from 0 to 1, the twin from 1 to 0, and both share ONE object.
 * Validator rule 26 checks the invariants.
 * @internal
 */
export interface EllipseCurve {
    /** Marks an elliptic arc. */ readonly type: 'ellipse';
    /** The center of the ellipse. */ readonly center: Vector3;
    /** `P(θ = 0) − center`. */
    readonly axisU: Vector3;
    /** `P(θ = π/2) − center`. */
    readonly axisV: Vector3;
    /** `θ` at `t = 0`. */
    readonly startAngle: number;
    /** Signed; `t = 1` is at `startAngle + sweepAngle`, `±2π` is a closed ellipse. */
    readonly sweepAngle: number;
}

/**
 * Degenerate curve: a straight line segment between the half-edge's
 * origin and destination vertices. Carries no geometric data — the
 * endpoints are the vertices themselves.
 *
 * This is the "zero" of the curve type hierarchy: every edge always
 * has a curve, and a straight line is the degenerate case.
 * @internal
 */
export interface LineCurve {
    /** Marks a straight line between the edge's two vertices. */ readonly type: 'line';
}

/**
 * The singleton straight-line curve. Shared by all straight edges.
 *
 * @internal
 */
export const LINE_CURVE: LineCurve = { type: 'line' } as const;

/**
 * Cubic (degree-3) non-rational Bezier curve in 3D. Four control
 * points: `P0` at parameter t=0 and `P3` at t=1 are the on-curve
 * endpoints; `P1` and `P2` are off-curve handles that control the
 * tangent directions and shape.
 *
 * Evaluation (de Casteljau form):
 *   B(t) = (1−t)³·P0 + 3(1−t)²·t·P1 + 3(1−t)·t²·P2 + t³·P3
 *
 * **ADR-009 scope:** degree is fixed at 3 (D2) and the curve is
 * non-rational (D1 — no weights). A future ADR may extend to
 * rational Bezier by adding per-control-point weights; the
 * non-rational case is the `w_i ≡ 1` special case of that.
 *
 * Convention: The half-edge from origin vertex to destination vertex
 * traverses t from 0 to 1 (P0 → P3). The twin traverses t from 1 to 0.
 * Both half-edges in a pair share the SAME BezierCurve object reference
 * — same twin-sharing pattern as {@link ArcCurve}. Tessellation and
 * sampling code use origin/destination endpoint comparison to
 * disambiguate which direction THIS half-edge walks.
 * @internal
 */
export interface BezierCurve {
    /** Marks a cubic Bézier curve. */ readonly type: 'bezier-cubic';
    /** The four control points: the ends P0 and P3, and the handles P1 and P2 between them. */ readonly controls: readonly [Vector3, Vector3, Vector3, Vector3];
}

/**
 * Rational cubic (degree-3) Bezier curve in 3D. Four control points
 * (same as {@link BezierCurve}) plus four positive weights `w_i > 0`.
 *
 * Evaluation:
 *   `R(t) = (Σ B_i(t) · w_i · P_i) / (Σ B_i(t) · w_i)` for t ∈ [0, 1],
 * where `B_i(t)` is the Bernstein basis of degree 3.
 *
 * Rational Beziers exactly represent any conic section (circles,
 * ellipses, hyperbolas, parabolas) with appropriate weights — see
 * Piegl & Tiller §1.4. They also serve as the piecewise primitive
 * for NURBS curves (IFC/STEP exchange — F5a Phase 3 import path).
 *
 * **Reduces to {@link BezierCurve}** when all weights are equal (the
 * non-rational case). `RationalBezierMath.ts` carries the evaluation
 * + tessellation primitives shipped in F5a Phase 1.
 *
 * Convention: The half-edge from origin vertex to destination vertex
 * traverses `t` from 0 → 1 (P0 → P3). The twin traverses 1 → 0. Both
 * half-edges in a pair share the SAME `RationalBezierCubic` object
 * reference — same twin-sharing pattern as {@link ArcCurve} and
 * {@link BezierCurve}.
 * @internal
 */
export interface RationalBezierCubic {
    /** Marks a rational cubic Bézier curve. */ readonly type: 'rational-bezier-cubic';
    /** The four control points: the ends P0 and P3, and the handles P1 and P2 between them. */ readonly controls: readonly [Vector3, Vector3, Vector3, Vector3];
    /** One positive weight for each control point. */ readonly weights: readonly [number, number, number, number];
}

/**
 * F5b kernel admission — non-rational Bezier curve of arbitrary degree
 * `n ≥ 1` in 3D. `controls.length` is `n + 1`; `controls[0]` is the
 * P0 endpoint (parameter `t = 0`), `controls[n]` is the Pn endpoint
 * (parameter `t = 1`), and the interior control points are off-curve
 * handles.
 *
 * Evaluation (de Casteljau form):
 *   `B(t) = Σ_{i=0}^{n} C(n, i) · (1−t)^{n−i} · t^i · P_i` for `t ∈ [0, 1]`.
 *
 * The cubic variants ({@link BezierCurve}, {@link RationalBezierCubic})
 * stay: a curve that happens to be cubic may be carried as either, and
 * evaluates the same. Math callers that know the degree is 3 can convert
 * via `bezierGeneralToCubic` / `rationalBezierGeneralToCubic`.
 *
 * Convention: The half-edge from origin vertex to destination vertex
 * traverses `t` from `0 → 1` (P0 → Pn). The twin traverses `1 → 0`.
 * Both half-edges in a pair share the SAME `BezierGeneralEdgeCurve`
 * object reference — same twin-sharing pattern as {@link ArcCurve} /
 * {@link BezierCurve} / {@link RationalBezierCubic}. Tessellation and
 * sampling resolve direction via the existing P0-vs-origin proximity
 * heuristic.
 *
 * **Scope (F5b-kernel — wire only).** Face-splitting on a general-
 * degree Bezier edge is not yet admitted; the corresponding
 * {@link FaceSurface} generalization (a `(1, n)`-developable bezier
 * face) is the next slice. Wire authoring + tessellation are admitted
 * here.
 * @internal
 */
export interface BezierGeneralEdgeCurve {
    /** Marks a Bézier curve of any degree. */ readonly type: 'bezier-general';
    /** Control points P0..Pn. Degree `n = controls.length - 1 ≥ 1`. */
    readonly controls: readonly Vector3[];
}

/**
 * F5b kernel admission — rational Bezier curve of arbitrary degree
 * `n ≥ 1` in 3D. `controls.length` is `n + 1`; `weights[i] > 0` is the
 * positive scalar weight on control point `i`.
 *
 * Evaluation:
 *   `R(t) = (Σ B_{i,n}(t) · w_i · P_i) / (Σ B_{i,n}(t) · w_i)` for
 * `t ∈ [0, 1]`, where `B_{i,n}` is the Bernstein basis of degree `n`.
 *
 * **Reduces to {@link BezierGeneralEdgeCurve}** when all weights are
 * equal — verified by test (1e-9 sample agreement). At `degree === 3`
 * this is interchangeable with the existing cubic
 * {@link RationalBezierCubic} variant; converters in
 * `BezierGeneralMath.ts` bridge the two.
 *
 * Same twin-sharing + direction conventions as
 * {@link BezierGeneralEdgeCurve}. Wire-only at admission; face-
 * splitting awaits the FaceSurface admission slice.
 * @internal
 */
export interface RationalBezierGeneralEdgeCurve {
    /** Marks a rational Bézier curve of any degree. */ readonly type: 'rational-bezier-general';
    /** The control points P0 to Pn. The degree is `controls.length − 1`. */ readonly controls: readonly Vector3[];
    /** One positive weight for each control point. */ readonly weights: readonly number[];
}

/**
 * ADR-026 Phase 3 — a 2D line segment in a host face's `(u, v)`
 * parameter space. The degenerate ("zero") trim-curve shape, mirroring
 * {@link LineCurve} for the 3D taxonomy. `start` / `end` are
 * `(u, v)` pairs; the segment interpolates linearly between them.
 *
 * The 3D geometry is recovered by the host's rail-pair surface
 * evaluation `S(u, v) = (1 − v) · railA(u) + v · railB(u)` (see
 * {@link SurfaceTrim}) — a `uv-line` does NOT in general map to a
 * straight 3D segment unless it runs along a ruling (`u`-constant,
 * the rulings being straight by the ADR-002 ruled-surface invariant).
 * @internal
 */
export interface UVLine {
    /** Marks a straight line in a surface's `(u, v)` parameters. */ readonly type: 'uv-line';
    /** `(u_start, v_start)` — both in `[0, 1]` for an interior trim. */
    readonly start: readonly [number, number];
    /** `(u_end, v_end)`. */
    readonly end: readonly [number, number];
}

/**
 * ADR-026 Phase 3 — a 2D circular arc in a host face's `(u, v)`
 * parameter space, mirroring {@link ArcCurve} for the 3D taxonomy but
 * in the flat parameter plane (no out-of-plane normal — the arc lives
 * in the `(u, v)` plane).
 *
 * Parameter `t ∈ [0, 1]` maps to `[startAngle, startAngle + sweepAngle]`.
 * The `(u, v)` point at parameter `t` is
 *   `angle = startAngle + t · sweepAngle`
 *   `UV(t) = center + radius · (cos(angle), sin(angle))`
 *
 * On a vertical-rules cylinder (rail-pair parameterization with `u`
 * the angular direction and `v` the axial direction) a constant-`v`
 * `uv-arc` traces the cylinder's circular cross-section — a curved 3D
 * polyline that follows the surface curvature.
 * @internal
 */
export interface UVArc {
    /** Marks a circular arc in a surface's `(u, v)` parameters. */ readonly type: 'uv-arc';
    /** The center, as `(u, v)`. */ readonly center: readonly [number, number];
    /** The radius, in `(u, v)` units. */ readonly radius: number;
    /** The angle at `t = 0`, in radians. */ readonly startAngle: number;
    /** The signed angle swept, in radians. `t = 1` is at `startAngle + sweepAngle`. */ readonly sweepAngle: number;
}

/**
 * ADR-026 Phase 4c (slice 4c-2) — a circle or circular arc defined in the
 * host face's **developed** (unrolled, arc-length) coordinates: the decal
 * circle of ADR-026 §4c.3.
 *
 * Unlike {@link UVArc}, whose circle lives in the normalized `(u, v)`
 * square (an ellipse on the wall unless `RΘ = h`), this circle lives in
 * the host's isometric development `D : (u, v) → ℝ²`
 * (`packages/kernel/src/core/math/RuledDevelopment.ts`), so its radius is an honest
 * on-surface length and its image on the wall is a round decal.
 *
 * **Intrinsic values only.** The development is fixed only up to a rigid
 * motion, so nothing here is a developed coordinate: the center is a
 * surface parameter, the radius an arc length, the angles are measured
 * from the developed image of `+∂S/∂u` at the center.
 *
 * Evaluation at `t ∈ [0, 1]`: `φ = startAngle + t·sweepAngle`,
 * `P = D(center) + radius·(cos φ·ê₁ + sin φ·ê₂)` with `ê₁ = D_u/|D_u|` at
 * the center and `ê₂ = ê₁` rotated +90°, then `(u, v) = D⁻¹(P)`.
 *
 * **Orientation.** The developed plane is oriented so that
 * counter-clockwise there is counter-clockwise about the host face's
 * FRONT (its loop-winding normal `S_u × S_v`). A positive sweep therefore
 * winds CCW seen from the host's front.
 *
 * **Self-loops.** A full circle (`|sweepAngle| = 2π`) is carried on a
 * self-loop edge (one vertex at the `t = 0` point); validator rule 15(e)
 * enforces self-loop ⇔ full sweep. Sub-arcs (`|sweepAngle| < 2π`) are in
 * the type for the deferred crossing split (4c-X).
 * @internal
 */
export interface DevelopedArc {
    /** Marks a circle drawn on a surface as it lies unrolled flat. */ readonly type: 'developed-arc';
    /** Center in the host's `(u, v)` domain; `u` canonical in `[0, 1)` on a closed band. */
    readonly center: readonly [number, number];
    /** Radius in WORLD units, measured on the surface (arc length in the development). */
    readonly radius: number;
    /** Angle of `t = 0`, from the developed direction of `+∂S/∂u` at the center. */
    readonly startAngle: number;
    /** Signed sweep; exactly `±2π` for the closed circle (a self-loop edge). */
    readonly sweepAngle: number;
}

/**
 * ADR-108 D7 — a geodesic circle on a rail-pair host that does not unroll
 * (a twisted quad, a hypar, a ruled surface between tilted circles): the
 * points at on-surface (geodesic) distance `radius` from the center.
 *
 * Evaluation at `t ∈ [0, 1]`: `φ = startAngle + t·sweepAngle`; the point
 * is the end of the geodesic that leaves the center in the tangent
 * direction `cos φ·ê₁ + sin φ·ê₂` and runs for arc length `radius`
 * (the exponential map), with `ê₁ = S_u/|S_u|` at the center and `ê₂` the
 * unit tangent 90° counter-clockwise from it about the host's FRONT
 * (`S_u × S_v`). The geodesic is integrated in `(u, v)`
 * (`math/GeodesicCircle.ts`, lazy).
 *
 * The fields are the developed arc's ({@link DevelopedArc}), and so is
 * their meaning: on a developable host the two curves are the same set
 * (ADR-026 §4c.3 stores intrinsics for exactly this). The kind is
 * separate because the evaluator is (ADR-108 D7), and because every
 * consumer that reads a development (the analytic pick, the disc bump,
 * the crossing solve) must not read one here.
 *
 * Only the full circle is admitted (a self-loop, `|sweepAngle| = 2π`,
 * rule 15(e)); `offset` must be 0 (rule 15).
 * @internal
 */
export interface GeodesicCircle {
    /** Marks a geodesic circle: the points at one distance from a center, measured on the surface. */ readonly type: 'geodesic-circle';
    /** Center in the host's `(u, v)` domain; `u` canonical in `[0, 1)` on a closed band. */
    readonly center: readonly [number, number];
    /** Geodesic radius in WORLD units, measured on the surface. */
    readonly radius: number;
    /** Polar angle of `t = 0`, from `+∂S/∂u` at the center. */
    readonly startAngle: number;
    /** Signed sweep; exactly `±2π` (a self-loop edge). */
    readonly sweepAngle: number;
}

/**
 * The two circle kinds stored by intrinsic center and radius
 * ({@link DevelopedArc}, {@link GeodesicCircle}). A consumer that only
 * needs the ring's `(u, v)` or points reads either through the lazy
 * evaluator; one that needs a development reads {@link DevelopedArc} only.
 * @internal
 */
export type IntrinsicCircle = DevelopedArc | GeodesicCircle;

/**
 * Is this `uvCurve` one of the intrinsic circles (not a `uv-line` /
 * `uv-arc`, which are straight lines and circles in the chart)?
 * @internal
 */
export function isIntrinsicCircleUV(uv: UVLine | UVArc | IntrinsicCircle): uv is IntrinsicCircle {
    return uv.type === 'developed-arc' || uv.type === 'geodesic-circle';
}

/**
 * ADR-026 Phase 3 — `SurfaceTrim` edge curve. The standard BREP device
 * for "this edge lies on *that* surface": the edge's 3D geometry is a
 * 2D curve (`uvCurve`) in the host face's `(u, v)` parameter space,
 * back-substituted through the host's rail-pair surface evaluation
 * `S(u, v) = (1 − v) · railA(u) + v · railB(u)`.
 *
 * **Descriptor-level, not Boolean-level** (ADR-026 §"The geometric
 * content"). Tessellation walks `uvCurve` and dereferences the host
 * face's rails at each `(u, v)` sample to emit a 3D polyline; the
 * accuracy benefit shows in *rendering and selection*, not in the
 * polyhedral Boolean substrate (which sees the tessellated soup).
 *
 * **By-id host reference.** `hostFaceId` references the host face by id
 * rather than by pointer. This avoids a literal pointer cycle (faces
 * own their boundary edges; a `SurfaceTrim` edge would otherwise point
 * back at a face) but means the edge depends on the host face's
 * existence for its geometry — `MeshValidator` checks the id resolves,
 * and `deleteEntities` cascade-deletes any `SurfaceTrim` edge whose
 * host face is removed (ADR-026 Consequences / "Negative").
 *
 * **Twin sharing.** Both half-edges of a pair share the SAME
 * `SurfaceTrim` object reference (same convention as {@link ArcCurve} /
 * {@link BezierCurve}). The half-edge from origin to destination
 * traverses the `uvCurve`'s `start → end` (uv-line) or `t = 0 → 1`
 * (uv-arc); the twin walks it in reverse. Tessellation resolves
 * direction via origin/destination endpoint comparison, same as the
 * other curve variants.
 *
 * **Scope (Phase 3 — kernel admission only).** Authoring tools do NOT
 * yet emit `SurfaceTrim` (that is Phase 4); `PromoteRegion` does not
 * yet admit it as a source boundary (Phase 5). This variant adds the
 * type + serialization + tessellation + validator only.
 * @internal
 */
export interface SurfaceTrim {
    /** Marks an edge drawn in a surface's `(u, v)` parameters. */ readonly type: 'surface-trim';
    /**
     * The id of the face whose surface this edge lies on. Resolved by
     * the kernel via `mesh.faces.get(hostFaceId)`. The host must expose
     * a rail pair (`surface.kind === 'ruled' | 'developable-bezier'`)
     * for tessellation to evaluate `S(u, v)`.
     */
    readonly hostFaceId: string;
    /**
     * The 2D curve in the host face's `(u, v)` parameter space — a
     * discriminated union mirroring the 3D `EdgeCurve` taxonomy.
     */
    readonly uvCurve: UVLine | UVArc | DevelopedArc | GeodesicCircle;
    /**
     * ADR-026 §4c.3 — normal offset in world units: the edge is
     * `S(uv(t)) + offset·N(uv(t))`, `N` the host's unit FRONT normal
     * (`S_u × S_v`, the loop-winding side). Omitted = 0. Admitted on the
     * `developed-arc` variant only (validator rule 15); the Offset bump's
     * top rim (4c-7) is its first producer.
     */
    readonly offset?: number;
}

/**
 * How a `surface-intersection` edge is followed between two consecutive
 * chart nodes (ADR-106): `u` or `s` is the ruling parameter that is
 * stepped while the other is solved; `seam` joins the two copies of one
 * point across a closed band's seam; `ruling` is a straight shared ruling.
 * @internal
 */
export type SurfaceIntersectionHold = 'u' | 's' | 'seam' | 'ruling';

/**
 * ADR-106 — an edge that IS the intersection of two rail-pair surfaces.
 *
 * Two quadrics generally share a degree-4 space curve with no rational
 * parameterization, so no Bézier or NURBS edge carries it exactly. This
 * edge stores the curve as what it is: the two surfaces, by value, and a
 * chart of nodes along the branch between the edge's two vertices. A
 * point between two nodes is found by holding one ruling parameter and
 * solving `g(u, s) = 0` for the other (`math/RuledRuledIntersection.ts`),
 * so every point of the edge lies on both surfaces to rounding.
 *
 * **By value.** Both rail pairs travel with the edge (the `trimmed-rail`
 * precedent): evaluation needs no mesh handle and no host cache, and the
 * edge survives the erasure of a face beside it. Validator rule 37
 * checks that the nodes still agree with the surfaces and with the
 * faces on either side.
 *
 * **The chart.** `nodes[k]` is `[u, v, s, t]`: the point is
 * `S₀(u, v) = S₁(s, t)`. `nodes[0]` is at the curve's `t = 0` end and the
 * last node at its `t = 1` end; `hold[k]` says how the span from
 * `nodes[k]` to `nodes[k + 1]` is followed. The nodes themselves are on
 * the curve, so the polyline through them is a valid, coarser reading of
 * it: that is what the eager render path draws until the evaluator's
 * lazy chunk has loaded.
 *
 * **Twin sharing.** Both half-edges of a pair share the SAME object; the
 * half-edge whose origin is the first node's point walks it forward.
 * Self-loops are not admitted (a closed curve is two edges).
 * @internal
 */
export interface SurfaceIntersectionCurve {
    /** Marks an edge where two surfaces given by rails meet. */ readonly type: 'surface-intersection';
    /** The two surfaces, by value. */
    readonly surfaces: readonly [RailPairValue, RailPairValue];
    /** `[u, v, s, t]` per node, in order along the edge. */
    readonly nodes: ReadonlyArray<[number, number, number, number]>;
    /** `hold.length === nodes.length − 1`. */
    readonly hold: readonly SurfaceIntersectionHold[];
}

/**
 * ADR-108 K4 (D6) — one of the two surfaces of a `patch-intersection`
 * edge, by value: a grid-kind surface (its face descriptor), or a rail pair
 * (a curved wall's, or a plane standing as flat rails).
 * @internal
 */
export type PatchIntersectionSurface =
    | {
        /** A patch surface, by value. */ readonly grid: TangentDevelopableFaceSurface | RationalBezierBicubicPatchFaceSurface | NurbsSurfaceBicubicFaceSurface | NurbsSurfaceFaceSurface }
    | {
        /** A surface given by two rails, by value. */ readonly rails: RailPairValue };

/**
 * ADR-108 K4 (D6) — an edge that IS the intersection of a grid-kind
 * surface (a rational bicubic patch, a NURBS surface, a tangent
 * developable) with another surface: ADR-106's `surface-intersection`
 * generalized beyond two rail pairs. The two surfaces travel with the
 * edge by value, with a chart of nodes `[u, v, s, t]` along it (each
 * surface in its own domain) and the nodes' points. Between two nodes the
 * curve is found by Newton on both surfaces in the plane square to the
 * span's chord (`PatchIntersectionEdge.ts`), so every point of the edge
 * lies on both surfaces to rounding; the polyline through the stored
 * points is the coarser reading drawn until that evaluator has loaded.
 *
 * Twin sharing as `surface-intersection`: both half-edges share the
 * object; the half-edge whose origin is `points[0]` walks it forward.
 * Validator rule 28 checks it.
 * @internal
 */
export interface PatchIntersectionCurve {
    /** Marks an edge where a patch surface meets another surface. */ readonly type: 'patch-intersection';
    /** The two surfaces, by value. */
    readonly surfaces: readonly [PatchIntersectionSurface, PatchIntersectionSurface];
    /** `[u, v, s, t]` per node, in order along the edge. */
    readonly nodes: ReadonlyArray<[number, number, number, number]>;
    /** The nodes' points (`S₀(u, v) = S₁(s, t)`), `points[0]` the `t = 0` end. */
    readonly points: readonly Vector3[];
}

/**
 * A "row" edge: a {@link RailTrimRim} by value. The curve
 * `S(uv(t)) + offset·N(uv(t))` on the rail pair it carries (the host),
 * the edge of a surface whose own rails are rows of that host (a
 * developable's normal offset, `offsetRailPair`): a rail of an offset
 * face, exact (R1), where no arc, conic or Bézier is. Evaluation, JSON
 * and transform are the rail value's (`TrimRimRail.ts`, lazy; until it
 * loads the edge reads as its chord). Admitted on a `uv-line` or a
 * `uv-arc`, never a self-loop (validator rule 38).
 *
 * Twin sharing as `surface-trim`: both half-edges share the object; the
 * half-edge whose origin is the curve's `t = 0` end walks it forward.
 * @internal
 */
export type RowEdgeCurve = RailTrimRim;

/**
 * Type guard: is this curve a row edge (a by-value trim rim)?
 * @internal
 */
export function isRowEdge(c: EdgeCurve): c is RowEdgeCurve {
    return c.type === 'trim-rim';
}

/** @internal */
export type EdgeCurve =
    | ArcCurve
    | EllipseCurve
    | LineCurve
    | BezierCurve
    | RationalBezierCubic
    | BezierGeneralEdgeCurve
    | RationalBezierGeneralEdgeCurve
    | SurfaceTrim
    | SurfaceIntersectionCurve
    | PatchIntersectionCurve
    | RailTrimRim;

/**
 * Type guard: is this curve a `surface-intersection` (ADR-106)?
 * @internal
 */
export function isSurfaceIntersection(c: EdgeCurve): c is SurfaceIntersectionCurve {
    return c.type === 'surface-intersection';
}

/**
 * Type guard: is this curve an arc (as opposed to a straight line or Bezier)?
 *
 * @internal
 */
export function isArc(c: EdgeCurve): c is ArcCurve {
    return c.type === 'arc';
}

/**
 * Type guard: is this curve an ellipse (ADR-107)?
 *
 * @internal
 */
export function isEllipse(c: EdgeCurve): c is EllipseCurve {
    return c.type === 'ellipse';
}

/**
 * Type guard: is this curve a conic edge, an arc or an ellipse? Both are
 * `P(θ) = C + cos θ·U + sin θ·V` over an angle interval, a plane, and
 * (when the sweep is a full turn) a self-loop.
 *
 * @internal
 */
export function isConic(c: EdgeCurve): c is ArcCurve | EllipseCurve {
    return c.type === 'arc' || c.type === 'ellipse';
}

/**
 * Type guard: is this curve a cubic Bezier?
 *
 * @internal
 */
export function isBezier(c: EdgeCurve): c is BezierCurve {
    return c.type === 'bezier-cubic';
}

/**
 * Type guard: is this curve a rational cubic Bezier?
 *
 * @internal
 */
export function isRationalBezier(c: EdgeCurve): c is RationalBezierCubic {
    return c.type === 'rational-bezier-cubic';
}

/**
 * Type guard: is this curve a general-degree non-rational Bezier
 * (F5b-kernel admission)?
 *
 * NOTE: this is a *strict* check — a curve admitted as the cubic
 * {@link BezierCurve} variant returns `false`, even though it
 * represents the same geometry. Callers that want either flavor
 * should test both with {@link isBezier}.
 * @internal
 */
export function isBezierGeneral(c: EdgeCurve): c is BezierGeneralEdgeCurve {
    return c.type === 'bezier-general';
}

/**
 * Type guard: is this curve a general-degree rational Bezier
 * (F5b-kernel admission)?
 *
 * Strict like {@link isBezierGeneral}: a curve admitted as the cubic
 * {@link RationalBezierCubic} variant returns `false`.
 * @internal
 */
export function isRationalBezierGeneral(
    c: EdgeCurve,
): c is RationalBezierGeneralEdgeCurve {
    return c.type === 'rational-bezier-general';
}

/**
 * The four Bézier edge kinds: one carrier, a single-span NURBS curve
 * (plan 202 K2).
 * The kind only says the degree (cubic or any) and whether there are
 * weights; readers that do not care go through {@link isBezierKind},
 * {@link bezierWeights} and {@link bezierOfKind} instead of a four-way
 * switch.
 * @internal
 */
export type BezierKindCurve = BezierCurve | RationalBezierCubic | BezierGeneralEdgeCurve | RationalBezierGeneralEdgeCurve;

/**
 * The type tag of a Bézier kind.
 * @internal
 */
export type BezierKindType = BezierKindCurve['type'];

/**
 * Is this curve one of the four Bézier kinds?
 * @internal
 */
export function isBezierKind<T extends { type: string }>(c: T): c is Extract<T, { type: BezierKindType }> {
    return c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic'
        || c.type === 'bezier-general' || c.type === 'rational-bezier-general';
}

/**
 * A Bézier kind's weights, or `null` for a polynomial one.
 * @internal
 */
export function bezierWeights(c: BezierKindCurve): readonly number[] | null {
    return c.type === 'rational-bezier-cubic' || c.type === 'rational-bezier-general' ? c.weights : null;
}

/**
 * A curve of the Bézier kind `type` on `controls` (and `weights`, for a
 * rational kind). The arrays are taken, not copied. A cubic kind takes
 * the first four controls and weights.
 * @internal
 */
export function bezierOfKind(type: BezierKindType, controls: readonly Vector3[], weights: readonly number[] | null): BezierKindCurve {
    switch (type) {
        case 'bezier-cubic':
            return { type, controls: [controls[0], controls[1], controls[2], controls[3]] };
        case 'rational-bezier-cubic':
            return { type, controls: [controls[0], controls[1], controls[2], controls[3]], weights: [weights![0], weights![1], weights![2], weights![3]] };
        case 'bezier-general':
            return { type, controls: controls as Vector3[] };
        case 'rational-bezier-general':
            return { type, controls: controls as Vector3[], weights: weights as number[] };
    }
}

/**
 * The narrowest Bézier kind for `controls` and `weights`: cubic when there
 * are four controls, rational when there are weights.
 * @internal
 */
export function narrowestBezierKind(controls: readonly Vector3[], weights: readonly number[] | null): BezierKindCurve {
    const cubic = controls.length === 4;
    const type: BezierKindType = weights
        ? (cubic ? 'rational-bezier-cubic' : 'rational-bezier-general')
        : (cubic ? 'bezier-cubic' : 'bezier-general');
    return bezierOfKind(type, controls, weights);
}

/**
 * Type guard: is this curve a {@link SurfaceTrim} (a 2D `(u, v)` curve
 * on a host face's surface) — ADR-026 Phase 3 admission?
 * @internal
 */
export function isSurfaceTrim(c: EdgeCurve): c is SurfaceTrim {
    return c.type === 'surface-trim';
}

/**
 * A {@link SurfaceTrim} whose `uvCurve` is a {@link DevelopedArc}.
 * @internal
 */
export type DevelopedArcTrim = SurfaceTrim & { uvCurve: DevelopedArc };

/**
 * Type guard: is this curve a `developed-arc` {@link SurfaceTrim}
 * (ADR-026 §4c.3)?
 * @internal
 */
export function isDevelopedArcTrim(c: EdgeCurve): c is DevelopedArcTrim {
    return c.type === 'surface-trim' && c.uvCurve.type === 'developed-arc';
}

/**
 * A {@link SurfaceTrim} whose `uvCurve` is a {@link GeodesicCircle}.
 * @internal
 */
export type GeodesicCircleTrim = SurfaceTrim & { uvCurve: GeodesicCircle };

/**
 * Type guard: is this curve a `geodesic-circle` {@link SurfaceTrim}
 * (ADR-108 D7)?
 * @internal
 */
export function isGeodesicCircleTrim(c: EdgeCurve): c is GeodesicCircleTrim {
    return c.type === 'surface-trim' && c.uvCurve.type === 'geodesic-circle';
}

/**
 * A {@link SurfaceTrim} whose `uvCurve` is an {@link IntrinsicCircle}.
 * @internal
 */
export type IntrinsicCircleTrim = DevelopedArcTrim | GeodesicCircleTrim;

/**
 * Type guard: is this curve a developed arc or a geodesic circle — a ring
 * the lazy evaluator reads (`DevelopedArcCore`)?
 * @internal
 */
export function isIntrinsicCircleTrim(c: EdgeCurve): c is IntrinsicCircleTrim {
    return c.type === 'surface-trim' && isIntrinsicCircleUV(c.uvCurve);
}

// --- Resolved-host cache (ADR-026 §4c.4.2) ---

/**
 * The non-serialized resolved-host cache: a non-owning reference from a
 * {@link SurfaceTrim} to the host `Face` its `hostFaceId` named when the
 * cache was last bound.
 *
 * A self-loop trim's chord is a single point, so the mesh-free chord
 * fallback every `surface-trim` used to take would silently collapse it
 * to a zero-area loop. The cache lets a consumer that holds no mesh
 * handle (`densifyLoop`, the raycast, the BSP soup) still evaluate the
 * trim against its host.
 *
 * Held in a `WeakMap` keyed by the trim OBJECT, not as a property on it:
 * it never reaches JSON, never makes a curve cyclic for a deep-equal or
 * `JSON.stringify`, and a COPY of a trim (a spread, a JSON round-trip)
 * does not inherit it — a copy is unbound until an op binds it, so it
 * fails loudly (`SurfaceTrimUnresolved`) rather than evaluating against
 * a face of another mesh.
 *
 * Bound by `fromJSON` (after every face exists) and by every op that
 * creates or rebinds a trim; checked by validator rule 15
 * (`cache === mesh.faces.get(hostFaceId)`).
 */
const resolvedHostCache = new WeakMap<SurfaceTrim, Face>();

/**
 * Bind (or rebind) a trim's resolved-host cache to `host`.
 * @internal
 */
export function bindSurfaceTrimHost(trim: SurfaceTrim, host: Face): void {
    resolvedHostCache.set(trim, host);
}

/**
 * The trim's resolved-host cache, or `undefined` when unbound.
 * @internal
 */
export function surfaceTrimHostCache(trim: SurfaceTrim): Face | undefined {
    return resolvedHostCache.get(trim);
}

/**
 * Drop a trim's resolved-host cache.
 * @internal
 */
export function unbindSurfaceTrimHost(trim: SurfaceTrim): void {
    resolvedHostCache.delete(trim);
}

/**
 * Why a {@link SurfaceTrim} could not be evaluated.
 *
 * - `host-unresolved`: no mesh was supplied and the resolved-host cache is
 *   unbound, or the mesh holds no face with `hostFaceId`.
 * - `host-has-no-rails`: the host exposes no rail pair.
 * - `host-not-developable`: a `developed-arc` host has no v1 development
 *   (non-developable, torsal-deferred, or degenerate).
 * - `offset-unsupported`: a non-zero `offset` on a `uv-line` / `uv-arc`.
 * - `evaluator-not-loaded`: the developed-arc evaluator (kept off the
 *   first-paint path, `DevelopedArcCore.ts`) has not finished loading.
 * - `uv-self-loop-unsupported`: a `uv-line` / `uv-arc` on a self-loop
 *   edge, sampled at explicit parameters (no producer makes one).
 * - `geodesic-unresolved` (ADR-108 D7): a `geodesic-circle` whose rays
 *   cannot be integrated on its host — a degenerate metric on the way
 *   (rulings that cross), rails the evaluator does not read, or no
 *   certified step count.
 * @internal
 */
export type SurfaceTrimUnresolvedReason =
    | 'host-unresolved'
    | 'host-has-no-rails'
    | 'host-not-developable'
    | 'offset-unsupported'
    | 'evaluator-not-loaded'
    | 'uv-self-loop-unsupported'
    | 'geodesic-unresolved';

/**
 * Thrown when a `surface-trim` edge must be evaluated and cannot be —
 * in particular for a SELF-LOOP trim, which never degrades to its chord
 * (a point). ADR-026 §4c.4.2.
 * @internal
 */
export class SurfaceTrimUnresolved extends Error {
    readonly reason: SurfaceTrimUnresolvedReason;
    readonly hostFaceId: string;
    constructor(reason: SurfaceTrimUnresolvedReason, hostFaceId: string, detail: string) {
        super(/* internal */ `SurfaceTrimUnresolved (${reason}) on host ${hostFaceId}: ${detail}`);
        this.name = 'SurfaceTrimUnresolved';
        this.reason = reason;
        this.hostFaceId = hostFaceId;
    }
}

/**
 * ADR-107 D6 — the one refusal for an ellipse edge that a consumer does
 * not carry yet. It names the consumer and, when there is one, the edge;
 * it is thrown before anything is changed. A consumer never reads an
 * ellipse as its chord in its place, and never tessellates silently where
 * it would have been exact for an arc.
 * @internal
 */
export class EllipseUnsupported extends Error {
    /** What refused: an operation or a module, in words. */
    readonly consumer: string;
    /** The half-edge carrying the ellipse, when one is at hand. */
    readonly edgeId: string | null;
    constructor(consumer: string, edgeId: string | null = null, detail?: string) {
        super(
            /* internal */ `${consumer} does not support elliptical edges yet`
            + (edgeId ? ` (edge ${edgeId})` : '')
            + (detail ? `: ${detail}` : '.'),
        );
        this.name = 'EllipseUnsupported';
        this.consumer = consumer;
        this.edgeId = edgeId;
    }
}

// --- Serialization ---

/** @internal */
export interface ArcCurveJSON {
    /** Marks a circular arc. */ readonly type: 'arc';
    /** The center of the arc's circle, as `[x, y, z]`. */ readonly center: readonly [number, number, number];
    /** The unit normal to the arc's plane, as `[x, y, z]`. */ readonly normal: readonly [number, number, number];
    /** The radius. */ readonly radius: number;
    /** The angle at `t = 0`, in radians, measured from `refAxis`. */ readonly startAngle: number;
    /** The signed angle swept, in radians. */ readonly sweepAngle: number;
    /** The unit vector from the center toward the arc's start, as `[x, y, z]`. */ readonly refAxis: readonly [number, number, number];
}

/**
 * Serialized form of an {@link EllipseCurve}. Seven fields of plain
 * numbers, written and read verbatim (ADR-107 D1): a load does no repair,
 * so `toJSON(fromJSON(j))` is `j`.
 * @internal
 */
export interface EllipseCurveJSON {
    /** Marks an elliptic arc. */ readonly type: 'ellipse';
    /** The center of the ellipse, as `[x, y, z]`. */ readonly center: readonly [number, number, number];
    /** The vector from the center to the point at `θ = 0`, as `[x, y, z]`. */ readonly axisU: readonly [number, number, number];
    /** The vector from the center to the point at `θ = π/2`, as `[x, y, z]`. */ readonly axisV: readonly [number, number, number];
    /** `θ` at `t = 0`, in radians. */ readonly startAngle: number;
    /** The signed sweep of `θ`, in radians. `±2π` is a closed ellipse. */ readonly sweepAngle: number;
}

/** @internal */
export interface LineCurveJSON {
    /** Marks a straight line between the edge's two vertices. */ readonly type: 'line';
}

/** @internal */
export interface BezierCurveJSON {
    /** Marks a cubic Bézier curve. */ readonly type: 'bezier-cubic';
    /** The four control points, as `[x, y, z]`. */ readonly controls: readonly [
        [number, number, number],
        [number, number, number],
        [number, number, number],
        [number, number, number],
    ];
}

/** @internal */
export interface RationalBezierCubicJSON {
    /** Marks a rational cubic Bézier curve. */ readonly type: 'rational-bezier-cubic';
    /** The four control points, as `[x, y, z]`. */ readonly controls: readonly [
        [number, number, number],
        [number, number, number],
        [number, number, number],
        [number, number, number],
    ];
    /** One positive weight for each control point. */ readonly weights: readonly [number, number, number, number];
}

/**
 * Serialized form of a {@link BezierGeneralEdgeCurve}. Variable-length
 * `controls` array (length `n + 1`); degree is `controls.length - 1`.
 * @internal
 */
export interface BezierGeneralJSON {
    /** Marks a Bézier curve of any degree. */ readonly type: 'bezier-general';
    /** The control points P0 to Pn, as `[x, y, z]`. */ readonly controls: readonly [number, number, number][];
}

/**
 * Serialized form of a {@link RationalBezierGeneralEdgeCurve}.
 * `controls.length === weights.length === n + 1`.
 * @internal
 */
export interface RationalBezierGeneralJSON {
    /** Marks a rational Bézier curve of any degree. */ readonly type: 'rational-bezier-general';
    /** The control points P0 to Pn, as `[x, y, z]`. */ readonly controls: readonly [number, number, number][];
    /** One positive weight for each control point. */ readonly weights: readonly number[];
}

/**
 * Serialized form of a {@link UVLine}. Structurally identical to the
 * in-memory shape (the `(u, v)` pairs are already plain `[number,
 * number]` tuples), broken out as a named type for symmetry with the
 * other JSON shapes and to pin the serialization contract.
 * @internal
 */
export interface UVLineJSON {
    /** Marks a straight line in a surface's `(u, v)` parameters. */ readonly type: 'uv-line';
    /** The start, as `(u, v)`. */ readonly start: readonly [number, number];
    /** The end, as `(u, v)`. */ readonly end: readonly [number, number];
}

/**
 * Serialized form of a {@link UVArc}.
 *
 * @internal
 */
export interface UVArcJSON {
    /** Marks a circular arc in a surface's `(u, v)` parameters. */ readonly type: 'uv-arc';
    /** The center, as `(u, v)`. */ readonly center: readonly [number, number];
    /** The radius, in `(u, v)` units. */ readonly radius: number;
    /** The angle at `t = 0`, in radians. */ readonly startAngle: number;
    /** The signed angle swept, in radians. */ readonly sweepAngle: number;
}

/**
 * Serialized form of a {@link DevelopedArc}.
 *
 * @internal
 */
export interface DevelopedArcJSON {
    /** Marks a circle drawn on a surface as it lies unrolled flat. */ readonly type: 'developed-arc';
    /** The center, in the host's `(u, v)` parameters. */ readonly center: readonly [number, number];
    /** The radius, measured on the surface. */ readonly radius: number;
    /** The angle at `t = 0`, in radians. */ readonly startAngle: number;
    /** The signed angle swept, in radians. */ readonly sweepAngle: number;
}

/**
 * Serialized form of a {@link GeodesicCircle} (ADR-108 D7).
 *
 * @internal
 */
export interface GeodesicCircleJSON {
    /** Marks a geodesic circle. */ readonly type: 'geodesic-circle';
    /** The center, in the host's `(u, v)` parameters. */ readonly center: readonly [number, number];
    /** The radius, measured on the surface. */ readonly radius: number;
    /** The angle at `t = 0`, in radians. */ readonly startAngle: number;
    /** The signed angle swept, in radians. Always `±2π`. */ readonly sweepAngle: number;
}

/**
 * Serialized form of a {@link SurfaceTrim}. `hostFaceId` is a plain
 * string id (the host face is resolved by-id, same as the rail-id
 * references in `FaceSurfaceJSON`); `uvCurve` is the serialized 2D
 * parameter-space curve.
 * @internal
 */
export interface SurfaceTrimJSON {
    /** Marks an edge drawn in a surface's `(u, v)` parameters. */ readonly type: 'surface-trim';
    /** The id of the face whose surface the edge lies on. */ readonly hostFaceId: string;
    /** The curve in the host face's `(u, v)` parameters. */ readonly uvCurve: UVLineJSON | UVArcJSON | DevelopedArcJSON | GeodesicCircleJSON;
    /** Omitted when the in-memory trim has no `offset`. */
    readonly offset?: number;
}

/** JSON for one by-value rail (a `trimmed-rail` face's, or a
 * `surface-intersection` edge's).
 * @internal */
export type RailCurveValueJSON =
    | ArcCurveJSON
    | EllipseCurveJSON
    | BezierCurveJSON
    | RationalBezierCubicJSON
    | BezierGeneralJSON
    | RationalBezierGeneralJSON
    | RailTrimRimJSON
    | PatchIntersectionJSON
    | {
        /** Marks a straight segment. */ readonly type: 'segment';
        /** Where the segment starts, as `[x, y, z]`. */ readonly a: readonly [number, number, number];
        /** Where the segment ends, as `[x, y, z]`. */ readonly b: readonly [number, number, number] };

/**
 * ADR-108 K4 — a by-value trim rim (`RailTrimRim`): the host surface by
 * value, the `(u, v)` curve, and the normal offset.
 * @internal
 */
export interface RailTrimRimJSON {
    /** Marks a rim drawn on a surface given by rails. */ readonly type: 'trim-rim';
    /** The host surface, as its two rails, by value. */ readonly host: {
        /** The host's first rail. */ readonly railA: RailCurveValueJSON;
        /** The host's second rail. */ readonly railB: RailCurveValueJSON };
    /** The curve in the host's `(u, v)` parameters. */ readonly uvCurve: UVLineJSON | UVArcJSON | DevelopedArcJSON;
    /** How far the rim stands off the host along its front normal. */ readonly offset: number;
}

/**
 * Serialized form of {@link SurfaceIntersectionCurve}.
 * @internal
 */
export interface SurfaceIntersectionJSON {
    /** Marks an edge where two surfaces given by rails meet. */ readonly type: 'surface-intersection';
    /** The two surfaces, each as its two rails, by value. */ readonly surfaces: readonly [
        {
            /** The surface's first rail. */ readonly railA: RailCurveValueJSON;
            /** The surface's second rail. */ readonly railB: RailCurveValueJSON },
        { /** The surface's first rail. */ railA: RailCurveValueJSON; /** The surface's second rail. */ railB: RailCurveValueJSON },
    ];
    /** `[u, v, s, t]` for each node, in order along the edge. */ readonly nodes: ReadonlyArray<[number, number, number, number]>;
    /** How each span between two nodes is followed. */ readonly hold: readonly SurfaceIntersectionHold[];
}

/**
 * Serialized form of {@link PatchIntersectionCurve}.
 * @internal
 */
export interface PatchIntersectionJSON {
    /** Marks an edge where a patch surface meets another surface. */ readonly type: 'patch-intersection';
    /** The two surfaces, by value. */ readonly surfaces: readonly [PatchIntersectionSurfaceJSON, PatchIntersectionSurfaceJSON];
    /** `[u, v, s, t]` for each node, in order along the edge. */ readonly nodes: ReadonlyArray<[number, number, number, number]>;
    /** The nodes' points, as `[x, y, z]`. */ readonly points: ReadonlyArray<[number, number, number]>;
}

/** @internal */
export type PatchIntersectionSurfaceJSON =
    | {
        /** A patch surface, by value. */ readonly grid: FaceSurfaceJSON | NurbsSurfaceFaceSurfaceJSON }
    | {
        /** The surface's first rail. */ readonly railA: RailCurveValueJSON;
        /** The surface's second rail. */ readonly railB: RailCurveValueJSON };

/** @internal */
export type EdgeCurveJSON =
    | ArcCurveJSON
    | EllipseCurveJSON
    | LineCurveJSON
    | BezierCurveJSON
    | RationalBezierCubicJSON
    | BezierGeneralJSON
    | RationalBezierGeneralJSON
    | SurfaceTrimJSON
    | SurfaceIntersectionJSON
    | PatchIntersectionJSON
    | RailTrimRimJSON;

/** @internal */
export function railValueToJSON(c: RailCurveValue): RailCurveValueJSON {
    if (c.type === 'segment') {
        return {
            type: 'segment',
            a: c.a.toArray() as [number, number, number],
            b: c.b.toArray() as [number, number, number],
        };
    }
    if (c.type === 'trim-rim') {
        // The `(u, v)` curve as a `surface-trim` writes it.
        const t = edgeCurveToJSON({ type: 'surface-trim', hostFaceId: '', uvCurve: c.uvCurve }) as SurfaceTrimJSON;
        return {
            type: 'trim-rim',
            host: { railA: railValueToJSON(c.host.railA), railB: railValueToJSON(c.host.railB) },
            uvCurve: t.uvCurve as RailTrimRimJSON['uvCurve'],
            offset: c.offset,
        };
    }
    return edgeCurveToJSON(c) as Exclude<RailCurveValueJSON, RailTrimRimJSON | { type: 'segment' }>;
}

/** `null` for anything that is not a rail value, or nested past `MAX_GEOMETRY_JSON_NESTING`.
 * @internal */
export function railValueFromJSON(data: RailCurveValueJSON): RailCurveValue | null {
    if (!data || typeof data !== 'object') return null;
    if (data.type === 'segment') {
        if (!Array.isArray(data.a) || !Array.isArray(data.b)) return null;
        return { type: 'segment', a: new Vector3().fromArray(data.a), b: new Vector3().fromArray(data.b) };
    }
    if (data.type === 'trim-rim') {
        // ADR-108 K4 — the host by value, and the `(u, v)` curve read as a
        // `surface-trim` reads it. A corrupt rim is refused.
        const a = data.host ? readNested(railValueFromJSON, data.host.railA) : null;
        const b = data.host ? readNested(railValueFromJSON, data.host.railB) : null;
        const uv = data.uvCurve;
        if (!a || !b || !uv || uv.type === ('geodesic-circle' as string) || !Number.isFinite(data.offset)) return null;
        let t: SurfaceTrim;
        try {
            t = edgeCurveFromJSON({ type: 'surface-trim', hostFaceId: '', uvCurve: uv }) as SurfaceTrim;
        } catch {
            return null;
        }
        const nums = t.uvCurve.type === 'uv-line' ? [...t.uvCurve.start, ...t.uvCurve.end]
            : [...t.uvCurve.center, t.uvCurve.radius, t.uvCurve.startAngle, t.uvCurve.sweepAngle];
        if (!nums.every(Number.isFinite)) return null;
        return { type: 'trim-rim', host: { railA: a, railB: b }, uvCurve: t.uvCurve as RailTrimRim['uvCurve'], offset: data.offset };
    }
    // ADR-107 slice 2 — an ellipse is a by-value rail as an arc is; ADR-108
    // K4 — so are the rational and general-degree Béziers (finite controls,
    // positive weights, one per control).
    if (data.type === 'rational-bezier-cubic' || data.type === 'bezier-general' || data.type === 'rational-bezier-general') {
        let c: RationalBezierGeneralEdgeCurve | BezierGeneralEdgeCurve;
        try {
            c = edgeCurveFromJSON(data) as RationalBezierGeneralEdgeCurve | BezierGeneralEdgeCurve;
        } catch {
            return null;
        }
        const ws = 'weights' in c ? c.weights : null;
        const ok = c.controls.length >= (data.type === 'rational-bezier-cubic' ? 4 : 2)
            && c.controls.every((p) => Number.isFinite(p.x + p.y + p.z))
            && (!ws || (ws.length === c.controls.length && ws.every((w) => w > 0 && Number.isFinite(w))));
        return ok ? c as RailCurveValue : null;
    }
    if (data.type === 'patch-intersection') {
        // A freeform shift's wall swept from a `patch-intersection` edge: the
        // chart by value, read as the edge reads it. A corrupt one is refused.
        try {
            const c = edgeCurveFromJSON(data) as PatchIntersectionCurve;
            return c.nodes.length >= 2 && c.points.length === c.nodes.length ? c : null;
        } catch {
            return null;
        }
    }
    if (data.type !== 'arc' && data.type !== 'ellipse' && data.type !== 'bezier-cubic') return null;
    return edgeCurveFromJSON(data) as ArcCurve | EllipseCurve | BezierCurve;
}

/** @internal */
export function edgeCurveToJSON(curve: EdgeCurve): EdgeCurveJSON {
    if (curve.type === 'line') return { type: 'line' };
    if (curve.type === 'trim-rim') return railValueToJSON(curve) as RailTrimRimJSON;
    if (curve.type === 'ellipse') {
        return {
            type: 'ellipse',
            center: curve.center.toArray() as [number, number, number],
            axisU: curve.axisU.toArray() as [number, number, number],
            axisV: curve.axisV.toArray() as [number, number, number],
            startAngle: curve.startAngle,
            sweepAngle: curve.sweepAngle,
        };
    }
    if (isBezierKind(curve)) {
        // The JSON keeps the kind's tag; the cubic kinds hold exactly four.
        const ws = bezierWeights(curve);
        return {
            type: curve.type,
            controls: curve.controls.map((p) => p.toArray() as [number, number, number]),
            ...(ws ? { weights: [...ws] } : {}),
        } as EdgeCurveJSON;
    }
    if (curve.type === 'patch-intersection') {
        const surf = (s: PatchIntersectionSurface): PatchIntersectionSurfaceJSON => ('grid' in s
            // An edge's copy that shares its surface's arrays with other edges' copies shares their JSON too.
            ? { grid: sharedGridJSON(s.grid, () => (s.grid.kind === 'nurbs-surface' ? nurbsSurfaceToJSON(s.grid) : gridSurfaceToJSON(s.grid))) }
            : { railA: railValueToJSON(s.rails.railA), railB: railValueToJSON(s.rails.railB) });
        return {
            type: 'patch-intersection',
            surfaces: [surf(curve.surfaces[0]), surf(curve.surfaces[1])],
            nodes: curve.nodes.map((n) => [n[0], n[1], n[2], n[3]]),
            points: curve.points.map((p) => p.toArray() as [number, number, number]),
        };
    }
    if (curve.type === 'surface-intersection') {
        const pair = (r: RailPairValue) => ({ railA: railValueToJSON(r.railA), railB: railValueToJSON(r.railB) });
        return {
            type: 'surface-intersection',
            surfaces: [pair(curve.surfaces[0]), pair(curve.surfaces[1])],
            nodes: curve.nodes.map((n) => [n[0], n[1], n[2], n[3]]),
            hold: [...curve.hold],
        };
    }
    if (curve.type === 'surface-trim') {
        // The uvCurve discriminated union is plain data (no Vector3),
        // so serialization is a structural deep-copy. Re-spread the
        // tuples / scalars explicitly so the JSON owns its own arrays
        // (no shared references with the in-memory curve).
        const uv = curve.uvCurve;
        const uvJSON: UVLineJSON | UVArcJSON | DevelopedArcJSON | GeodesicCircleJSON =
            uv.type === 'uv-line'
                ? {
                    type: 'uv-line',
                    start: [uv.start[0], uv.start[1]],
                    end: [uv.end[0], uv.end[1]],
                }
                : {
                    type: uv.type,
                    center: [uv.center[0], uv.center[1]],
                    radius: uv.radius,
                    startAngle: uv.startAngle,
                    sweepAngle: uv.sweepAngle,
                };
        return {
            type: 'surface-trim',
            hostFaceId: curve.hostFaceId,
            uvCurve: uvJSON,
            ...(curve.offset !== undefined ? { offset: curve.offset } : {}),
        };
    }
    return {
        type: 'arc',
        center: curve.center.toArray() as [number, number, number],
        normal: curve.normal.toArray() as [number, number, number],
        radius: curve.radius,
        startAngle: curve.startAngle,
        sweepAngle: curve.sweepAngle,
        refAxis: curve.refAxis.toArray() as [number, number, number],
    };
}

/** @internal */
export function edgeCurveFromJSON(data: EdgeCurveJSON): EdgeCurve {
    if (data.type === 'line') return LINE_CURVE;
    if (data.type === 'trim-rim') {
        // A row that will not read back gets a degenerate host; validator
        // rule 38 then reports the edge. A load never throws on one edge.
        const row = railValueFromJSON(data);
        if (row && row.type === 'trim-rim') return row;
        const zero = (): RailCurveValue => ({ type: 'segment', a: new Vector3(), b: new Vector3() });
        return { type: 'trim-rim', host: { railA: zero(), railB: zero() }, uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 0] }, offset: 0 };
    }
    if (data.type === 'ellipse') {
        // Verbatim (ADR-107 D1): no normalization on load, so a document
        // reads back to the same bits. A round ellipse a foreign writer
        // stored stays an ellipse until something writes it.
        return {
            type: 'ellipse',
            center: new Vector3().fromArray(data.center),
            axisU: new Vector3().fromArray(data.axisU),
            axisV: new Vector3().fromArray(data.axisV),
            startAngle: data.startAngle,
            sweepAngle: data.sweepAngle,
        };
    }
    if (isBezierKind(data)) {
        const ws = 'weights' in data ? data.weights : null;
        return bezierOfKind(data.type, data.controls.map((c) => new Vector3().fromArray(c)), ws ? [...ws] : null);
    }
    if (data.type === 'patch-intersection') {
        // A surface that will not read back is replaced by a degenerate
        // one; validator rule 28 then reports the edge. A load never throws.
        const zero = (): RailPairValue => ({
            railA: { type: 'segment', a: new Vector3(), b: new Vector3() },
            railB: { type: 'segment', a: new Vector3(), b: new Vector3() },
        });
        const surf = (s: PatchIntersectionSurfaceJSON | undefined): PatchIntersectionSurface => {
            if (s && 'grid' in s) {
                if (s.grid.kind === 'nurbs-surface') {
                    const general = nurbsSurfaceFromJSON(s.grid);
                    return general ? { grid: general } : { rails: zero() };
                }
                const g = isGridSurfaceJSON(s.grid) ? gridSurfaceFromJSON(s.grid) : null;
                return g !== null && g.kind !== 'planar' ? { grid: g } : { rails: zero() };
            }
            const a = s ? readNested(railValueFromJSON, s.railA) : null, b = s ? readNested(railValueFromJSON, s.railB) : null;
            return { rails: a && b ? { railA: a, railB: b } : zero() };
        };
        return {
            type: 'patch-intersection',
            surfaces: [surf(data.surfaces?.[0]), surf(data.surfaces?.[1])],
            nodes: (data.nodes ?? []).map((n) => [n[0], n[1], n[2], n[3]]),
            points: (data.points ?? []).map((p) => new Vector3().fromArray(p)),
        };
    }
    if (data.type === 'surface-intersection') {
        // A rail that will not read back is replaced by a degenerate
        // segment; validator rule 37 then reports the edge (its nodes no
        // longer lie on that surface). A load never throws on one edge.
        const zero = (): RailCurveValue => ({ type: 'segment', a: new Vector3(), b: new Vector3() });
        const pair = (r: { railA: RailCurveValueJSON; railB: RailCurveValueJSON }): RailPairValue => ({
            railA: readNested(railValueFromJSON, r?.railA) ?? zero(),
            railB: readNested(railValueFromJSON, r?.railB) ?? zero(),
        });
        return {
            type: 'surface-intersection',
            surfaces: [pair(data.surfaces?.[0]), pair(data.surfaces?.[1])],
            nodes: (data.nodes ?? []).map((n) => [n[0], n[1], n[2], n[3]]),
            hold: [...(data.hold ?? [])],
        };
    }
    if (data.type === 'surface-trim') {
        // Plain-data deep-copy back into the in-memory shape. Re-spread
        // the tuples / scalars so the deserialized curve owns its own
        // arrays (no shared references with the JSON object).
        // The resolved-host cache is NOT restored here — the host face
        // may not exist yet; `HalfEdgeMeshIO.fromJSON` binds it after
        // every face is built.
        const uv = data.uvCurve;
        const uvCurve: UVLine | UVArc | DevelopedArc | GeodesicCircle =
            uv.type === 'uv-line'
                ? {
                    type: 'uv-line',
                    start: [uv.start[0], uv.start[1]],
                    end: [uv.end[0], uv.end[1]],
                }
                : {
                    type: uv.type,
                    center: [uv.center[0], uv.center[1]],
                    radius: uv.radius,
                    startAngle: uv.startAngle,
                    sweepAngle: uv.sweepAngle,
                };
        return {
            type: 'surface-trim',
            hostFaceId: data.hostFaceId,
            uvCurve,
            ...(data.offset !== undefined ? { offset: data.offset } : {}),
        };
    }
    if ((data as { type?: unknown }).type !== 'arc') {
        // A kind this build does not know (a document written by a newer
        // build). Read as an arc it would come back with missing fields and
        // be drawn as garbage; refuse the load instead.
        throw new Error(
            `edgeCurveFromJSON: unknown edge curve type '${String((data as { type?: unknown }).type)}' ` +
            '(this document was written by a newer build)',
        );
    }
    // Arc. JSON number round-trips are exact (shortest-repr doubles), so
    // a basis this kernel wrote comes back bit-for-bit, and
    // `normalizeArcBasis` — idempotent at ulp scale —
    // returns it unchanged: `toJSON(fromJSON(j))` is `j`. A basis off
    // unit by more than an ulp but within `TOLERANCES.arcOrthonormality`
    // (a truncated-precision or foreign writer) is repaired here as
    // before. A basis beyond that band was not written by this kernel:
    // it is loaded VERBATIM, not silently "fixed" (renormalizing would
    // guess which vector is right and slide the circle off its
    // vertices), so validator rule 19 reports it.
    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3().fromArray(data.center),
        normal: new Vector3().fromArray(data.normal),
        radius: data.radius,
        startAngle: data.startAngle,
        sweepAngle: data.sweepAngle,
        refAxis: new Vector3().fromArray(data.refAxis),
    };
    return isArcBasisOrthonormal(arc, TOLERANCES.arcOrthonormality)
        ? normalizeArcBasis(arc)
        : arc;
}
