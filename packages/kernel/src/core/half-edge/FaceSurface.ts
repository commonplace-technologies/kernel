/**
 * ADR-002 — Face interior surface descriptor.
 *
 * The kernel's face invariant is that every face is a ruled surface.
 * Planes are the degenerate case with two straight parallel rails, so
 * we encode them as `undefined` or `{kind: 'planar'}` and reserve the
 * `{kind: 'ruled', ...}` variant for genuinely curved faces.
 *
 * A ruled surface is parameterized as
 *   S(u, v) = (1 − v) · A(u) + v · B(u)
 * where `A` and `B` are the rail curves and every fixed-`u` line
 * between them is a straight "ruling". The face's boundary loop
 * contains both rails plus two straight ruling edges.
 *
 * The ruling classification (parallel, converging, general) is no
 * longer stored on the surface descriptor. It is derived from the
 * geometry by `classifyRuling()` in `packages/kernel/src/core/analysis/RulingClassifier.ts`
 * when needed for analysis or unfold dispatch.
 *
 * See ADR-002.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import type { BezierCurve, RailCurveValueJSON, RationalBezierCubic } from './EdgeCurve';
import { isSurfaceTrim, railValueFromJSON, railValueToJSON } from './EdgeCurve';
import { gridSurfaceFromJSON, gridSurfaceToJSON, isGridSurface, isGridSurfaceJSON, nurbsSurfaceFromJSON, nurbsSurfaceToJSON, readNested } from './GridSurfaceJSON';
// The grid kinds' JSON lives in `GridSurfaceJSON.ts` (shared with the edge curves); re-exported for its importers.
export { nurbsSurfaceFromJSON, nurbsSurfaceToJSON } from './GridSurfaceJSON';
export type { RailCurveValueJSON };
import type { RailPairValue } from '../math/RailPairSurface';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import type { RationalBezierBicubicPatch } from '../math/RationalBezierSurfaceMath';
import type { NurbsSurface, NurbsSurfaceBicubic, RationalBezierPatchGeneral } from '../math/NurbsSurfaceMath';
import { isByValueSurfaceBorne } from './CurveCarrier';

/**
 * Descriptor for the interior of a face. Absent or `'planar'` means
 * the face is planar (the historical default).
 * @internal
 */
export type FaceSurface =
    | {
        /** Marks a flat face. */ readonly kind: 'planar' }
    | RuledFaceSurface
    | RuledChainFaceSurface
    | DevelopableBezierSurface
    | TangentDevelopableFaceSurface
    | RationalBezierBicubicPatchFaceSurface
    | NurbsSurfaceBicubicFaceSurface
    | HostPatchFaceSurface
    | TrimmedRailFaceSurface
    | TrimmedPatchFaceSurface;

/**
 * Discriminator extracted from {@link FaceSurface}. Used as the key
 * type for ADR-043's `FaceKindInvariantPolicy` registry — each kind
 * ships its own per-mutation policy implementation. Mirrors the
 * `'kind'` discriminator of every `FaceSurface` variant.
 * @internal
 */
export type FaceSurfaceKind = FaceSurface['kind'];

/**
 * Ruled face interior. `railA` and `railB` are half-edges on this
 * face's own boundary loop. The remaining boundary half-edges are
 * straight rulings connecting corresponding rail endpoints.
 *
 * Orientation convention for `'parallel'` rulings: walking the CCW
 * boundary loop, rail A goes `u=0 → u=1` and rail B goes `u=1 → u=0`.
 * This matches the topology produced by `extrudeFace` where the side
 * face loop is `(baseEdge, pillar2, topEdgeTwin, downPillar1)`.
 * @internal
 */
export interface RuledFaceSurface {
    /** Marks a ruled surface: straight rulings joining two rails on the face's boundary. */ readonly kind: 'ruled';
    /** One of the face's boundary half-edges — "bottom" rail. */
    readonly railA: HalfEdge;
    /** Another of the face's boundary half-edges — "top" rail. */
    readonly railB: HalfEdge;
}

/**
 * ADR-100 amendment (2026-10-19) — a ruled face with more than four
 * corners: its rails are CHAINS of straight boundary edges.
 *
 * `rulingA` and `rulingB` are two straight, non-adjacent half-edges of the
 * face's outer loop. They split the rest of the loop into two chains,
 * and the surface is ruled between them:
 *   S(u, v) = (1 − v)·A(u) + v·B(u)
 * where `A` is the chain from `rulingB`'s end back to `rulingA`'s start
 * (walked backwards, so it runs `u = 0 → 1` from `rulingA`), `B` is the
 * chain from `rulingA`'s end to `rulingB`'s start, and each chain is
 * parameterized by its own normalized arc length. Every boundary edge is
 * straight, so between consecutive breakpoints of the two chains the
 * surface is a bilinear patch (ADR-003's twist), and the face is the
 * n-sided case of a `ruled` quad. It reads its surface off its own
 * boundary, so a vertex move carries it, as it carries a quad.
 *
 * See `RuledChain.ts`.
 * @internal
 */
export interface RuledChainFaceSurface {
    /** Marks a ruled face of many straight sides, read off its boundary between two rulings. */ readonly kind: 'ruled-chain';
    /** The ruling at `u = 0`, from `A(0)` to `B(0)`. */
    readonly rulingA: HalfEdge;
    /** The ruling at `u = 1`, from `B(1)` to `A(1)`. */
    readonly rulingB: HalfEdge;
}

/**
 * ADR-009 Phase F.2 — developable (1, 3) Bezier patch.
 *
 * The face's underlying surface is a ruled blend of two cubic Bezier
 * rails:
 *   σ(u, v) = (1 − v)·α(u) + v·β(u)
 * where α(u) is `railA`'s curve (cubic Bezier) and β(u) is `railB`'s
 * curve. The two rails plus two straight ruling edges (LineCurve)
 * form the face's 4-edge boundary loop, identical in topology to
 * `RuledFaceSurface` — the only difference is the rail edge curves
 * and the Lang–Röschel constraint that makes the patch developable.
 *
 * **Constraint:** the eight control points of α and β must satisfy
 * the Lang–Röschel ladder coplanarity equations (one per rung,
 * j = 0, 1, 2), and the rulings must not twist (`rulingTwistRatio`:
 * the ladder alone is not sufficient). `MeshValidator` checks this; the constructor
 * `HalfEdgeMesh.makeDevelopableBezierFace` rejects rails that don't
 * satisfy it. See ADR-009 §4.
 *
 * **Boundary walk convention** matches `RuledFaceSurface`: walking
 * the CCW boundary loop, `railA` goes `u = 0 → 1` and `railB` goes
 * `u = 1 → 0`. The half-edge direction does NOT necessarily match
 * the underlying `BezierCurve`'s `t = 0 → 1` direction —
 * `isLangRoschelDevelopable` (in `BezierMath`) and the future
 * tessellator resolve via origin/destination comparison, same as
 * F1's `tessellateHalfEdge` does for arc edges.
 * @internal
 */
export interface DevelopableBezierSurface {
    /** Marks a developable surface between two Bézier rails. */ readonly kind: 'developable-bezier';
    /** Boundary half-edge whose curve is α — walks `u = 0 → 1` in the loop. */
    readonly railA: HalfEdge;
    /** Boundary half-edge whose curve is β — walks `u = 1 → 0` in the loop. */
    readonly railB: HalfEdge;
}

/**
 * ADR-031 F5c-kernel — tangent-developable face surface.
 *
 * The face's underlying surface is the envelope of the tangent lines
 * of a 3D directrix curve `c(t)`. Parameterized as
 *
 *   S(t, s) = c(t) + s · c'(t),    t ∈ [0, 1], s ∈ [s_min, s_max]
 *
 * where `c'(t)` is the un-normalized parameter-domain tangent of the
 * directrix and `sRange` is the constant ruling parameter range. The
 * surface is **developable by construction** — Gaussian curvature
 * vanishes identically (off the edge of regression at `s = 0`). No
 * constraint check is needed; the construction itself guarantees `K = 0`.
 *
 * **Why the directrix lives on the surface, not on an edge.** The
 * directrix generates the surface's geometry but is **not** itself a
 * face boundary half-edge — the directrix can sit outside the patch's
 * `(t, s)` rectangle entirely (e.g. when `s_min > 0`). Compare with
 * `DevelopableBezierSurface` where both rails ARE boundary half-edges;
 * here the directrix is a surface-private curve. The boundary loop has
 * its own four half-edges (two t-constant Bezier curves at `s = s_min`
 * and `s = s_max`, two s-constant straight rulings at `t = 0` and `t = 1`)
 * that are independent geometric entities derived from the directrix.
 *
 * **Admitted directrix types (ADR-031 §8):**
 *
 * - `BezierCurve` (non-rational cubic) — original admission per §7.
 *   Boundary edges at constant `s` are themselves cubic Beziers via
 *   the closed-form derivation `B(t) = c(t) + s · c'(t)` followed by
 *   degree-elevating `c'` from degree 2 to 3.
 * - `RationalBezierCubic` (cubic with positive weights) — admits exact
 *   conic-section directrices. The closed-form boundary derivation
 *   would land in a higher-degree rational Bezier; for v1 we sample
 *   the boundary as a polyline (see `makeTangentDevelopableFace`).
 *   The surface evaluation through the math substrate is exact —
 *   only the half-edge boundary GEOMETRY is lossy.
 * - `NurbsCurveCubic` (degree-3 clamped, positive weights) — same
 *   polyline boundary treatment as rational. The math substrate
 *   internally decomposes via Phase 3a (`decomposeNurbsToRationalBeziers`)
 *   on each evaluation.
 *
 * See ADR-031 (§7 for v1
 * admission, §8 for the rational + NURBS extension) for the math
 * derivation and the rationale for carrying the directrix on the
 * surface descriptor.
 * @internal
 */
export interface TangentDevelopableFaceSurface {
    /** Marks a tangent developable: the surface swept by the tangent lines of a curve. */ readonly kind: 'tangent-developable';
    /**
     * The directrix curve. Three admitted shapes — all of which carry
     * the same `c(t)`, `c'(t)` evaluation contract to the math
     * substrate. `BezierCurve` enables a closed-form Bezier boundary
     * at constant `s`; `RationalBezierCubic` and `NurbsCurveCubic`
     * use polyline boundary edges with exact-math surface evaluation
     * (ADR-031 §8).
     *
     * Lives on the surface descriptor (not on a boundary half-edge)
     * because the directrix can sit outside the patch's extent (e.g.
     * when `s_min > 0`, the directrix is the edge of regression and
     * lies between the patch and `s = 0`).
     */
    readonly directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic;
    /**
     * Ruling parameter range `[s_min, s_max]` with `s_min < s_max`.
     * Constant across `t` for v1. Future slice may admit `sRange` as
     * a function of `t` for trim along the rulings.
     */
    readonly rulingRange: readonly [number, number];
}

/**
 * ADR-009 F5a Phase 3d-kernel — rational bicubic Bezier patch face surface.
 *
 * The face's underlying surface is a rational bicubic Bezier patch — a
 * tensor-product Bezier surface defined by a 4×4 net of control points
 * and a 4×4 net of positive weights. Parameterized as
 *
 *   S(u, v) = (Σ_i Σ_j B_i(u) B_j(v) w_{i,j} P_{i,j})
 *           / (Σ_i Σ_j B_i(u) B_j(v) w_{i,j})
 *
 * for `(u, v) ∈ [0, 1]²`, where `B_k(t)` is the cubic Bernstein basis.
 *
 * **The first non-developable face kind in the kernel.** Planar, ruled,
 * developable-bezier, and tangent-developable faces are all developable
 * by construction (or by validated constraint). A rational bicubic
 * Bezier patch is **generally NOT developable** — its Gaussian curvature
 * `K` varies across the patch (a saddle has `K < 0`, a dome has
 * `K > 0`, only an isolated subset of patches are flat). Developability
 * analysis (`Developability.ts`) treats this kind as "not developable"
 * and unfold (`Unfold.ts`) returns `null` — both are normal outcomes,
 * not errors.
 *
 * **Boundary derivation.** The four boundary curves are themselves
 * rational cubic Beziers, derived directly from edges of the 4×4 net:
 *
 *   - `u = 0`: rational cubic in `v` with controls `P_{0,0..3}` /
 *              weights `w_{0,0..3}`.
 *   - `u = 1`: rational cubic in `v` with controls `P_{3,0..3}` /
 *              weights `w_{3,0..3}`.
 *   - `v = 0`: rational cubic in `u` with controls `P_{0..3,0}` /
 *              weights `w_{0..3,0}`.
 *   - `v = 1`: rational cubic in `u` with controls `P_{0..3,3}` /
 *              weights `w_{0..3,3}`.
 *
 * All four boundary curves are `RationalBezierCubic` — already admitted
 * to `EdgeCurve` via Phase 2a. The face's 4-edge boundary loop carries
 * these as its half-edge curves.
 *
 * **Storage.** `controls` and `weights` are flat row-major arrays of
 * length 16, matching the math substrate's `RationalBezierBicubicPatch`
 * exactly:
 *
 *   `controls[i * 4 + j] = P_{i,j}`
 *   `weights[i * 4 + j]  = w_{i,j}`
 *
 * with `i` indexing the `u`-direction and `j` indexing the `v`-direction.
 * Weights must all be positive and finite.
 *
 * **v1 scope (this admission slice):**
 * - Single-patch faces only. Stitching a grid of patches into a
 *   connected face cluster (from a decomposed NURBS surface) is a
 *   follow-up — the math is in `NurbsSurfaceMath.ts`, the builder
 *   logic is deferred.
 * - No extrude / offset support. Such operations would need to
 *   translate the 16 controls in lockstep with the corner vertices and
 *   rederive the four boundary curves — analogous to the
 *   `developable-bezier` and `tangent-developable` deferrals.
 * - No exact raycast — picking falls back to tessellation.
 *
 * See ADR-009 Section D4
 * "Hybrid primitive — curve on edge, constraint on face": the
 * `RationalBezierCubic` boundary curves live on the half-edges (D4
 * convention) and the patch's full control / weight net lives on the
 * face descriptor (this variant).
 * @internal
 */
export interface RationalBezierBicubicPatchFaceSurface {
    /** Marks a rational bicubic Bézier patch. */ readonly kind: 'rational-bezier-bicubic-patch';
    /**
     * 4×4 control net, row-major: `controls[i * 4 + j] = P_{i,j}`,
     * with `i` indexing the u-direction and `j` indexing the
     * v-direction. Length 16.
     */
    readonly controls: readonly Vector3[];
    /**
     * 4×4 weight net, row-major: `weights[i * 4 + j] = w_{i,j}`.
     * Length 16. Each weight must be a positive finite number.
     */
    readonly weights: readonly number[];
}

/**
 * ADR-035 — single-source NURBS surface face kind.
 *
 * The face owns the entire NURBS surface — its full `(uCount × vCount)`
 * control net, weights, and clamped knot vectors `knotsU` / `knotsV` —
 * as the geometric source of truth. The surface is generally
 * non-developable (Gaussian curvature varies across the patch);
 * downstream operations decompose it lazily into a `numPiecesU ×
 * numPiecesV` grid of `RationalBezierBicubicPatch` patches via
 * `decomposeNurbsSurfaceToRationalBezierPatches`, with the result cached
 * on `cachedPatches` so repeated tessellation / raycast / bounding-box
 * calls do not re-pay the decomposition cost.
 *
 * **Why a single face for the entire NURBS, not a grid of patches?**
 * The decomposition into Bezier patches preserves inter-patch `Gᵏ`
 * continuity at the time of decomposition, but once stored as
 * independent kernel faces the patches' control nets are detached from
 * their neighbors — any subsequent edit (control-point translation,
 * refinement, etc.) breaks `G¹` and `G²` continuity. By making the
 * entire NURBS surface ONE face, the kernel reflects user intuition
 * (a NURBS surface IS one face) and edits maintain continuity for
 * free via the NURBS representation. (Option A of
 * ADR-035.)
 *
 * **Boundary derivation.** The four boundary curves are themselves
 * cubic NURBS curves in one parameter:
 *
 *   - `u = 0`: rational cubic NURBS in `v` with controls
 *              `surface.controls[0 * vCount + j]` for j = 0..vCount-1
 *              and knots `surface.knotsV`.
 *   - `u = 1`: same in `v` with controls
 *              `surface.controls[(uCount - 1) * vCount + j]`.
 *   - `v = 0`: rational cubic NURBS in `u` with controls
 *              `surface.controls[i * vCount + 0]` for i = 0..uCount-1
 *              and knots `surface.knotsU`.
 *   - `v = 1`: same in `u` with controls
 *              `surface.controls[i * vCount + (vCount - 1)]`.
 *
 * Each boundary NURBS curve is decomposed (Phase 3a math via
 * `decomposeNurbsToRationalBeziers`) into one rational cubic Bezier
 * sub-edge per distinct internal knot interval. The face's boundary
 * loop carries those sub-edges as its half-edge curves (each is a
 * `rational-bezier-cubic` from `EdgeCurve`, already admitted via F5a
 * Phase 2a). The total boundary half-edge count is
 *
 *     2 · (distinctInternalU + 1) + 2 · (distinctInternalV + 1)
 *
 * — for a 4×4 NURBS (no internal knots), this is 4. For a 5×4 NURBS
 * (1 internal u-knot, 0 internal v-knots), this is
 * `2 · 2 + 2 · 1 = 6`.
 *
 * **Storage.** The `surface` field carries the full math substrate
 * representation. Per-component invariants (counts, weights positive,
 * knots clamped + non-decreasing) match `NurbsSurfaceBicubic` and are
 * enforced by the builder and `MeshValidator` rule 7.8.
 *
 * **Cache (`cachedPatches`).** Optional. The first call to a dispatch
 * arm that needs the decomposed Bezier patches (tessellation,
 * raycast, bounding-box-via-patch-controls) populates the cache via
 * `decomposeNurbsSurfaceToRationalBezierPatches`. The cache is shaped
 * as a 2D array `cachedPatches[i][j]` with `i ∈ [0, numPiecesU)`
 * and `j ∈ [0, numPiecesV)` matching the math substrate's output.
 *
 * For Phase 1 the surface is **immutable after construction**, so the
 * cache lives for the entire face lifetime. A future slice that admits
 * NURBS surface editing will need an invalidation step on every
 * mutation; that mechanism is deferred along with the mutation API
 * itself.
 *
 * **v1 scope (this admission slice):**
 * - Bicubic only (degree 3 in both directions), per the math substrate.
 * - No NURBS mutation API — the surface is constructed and then
 *   immutable.
 * - No exact raycast — picking falls back to tessellation of the
 *   decomposed patch grid.
 * - No extrude / offset support — the operation would require
 *   translating all `uCount × vCount` controls in lockstep with the
 *   corner vertices and rederiving the four boundary curves' sub-edges.
 *   Reject explicitly in those dispatch arms.
 * - No NURBS curve admission to `EdgeCurve` (Phase 3b of the ADR).
 *   Boundary edges are decomposed to rational cubic Beziers, the
 *   already-admitted edge curve variant.
 *
 * See ADR-035 for the full design
 * pick (Option A) and the relationship to ADR-009 F5a Phase 3d.
 * @internal
 */
export interface NurbsSurfaceBicubicFaceSurface {
    /** Marks a bicubic NURBS surface. */ readonly kind: 'nurbs-surface-bicubic';
    /**
     * The full NURBS surface — entire `(uCount × vCount)` control /
     * weight net plus clamped `knotsU` / `knotsV`. Single source of
     * truth for the face's geometry. Decomposition for tessellation /
     * raycast / bbox happens lazily through `cachedPatches`.
     */
    readonly surface: NurbsSurfaceBicubic;
    /**
     * Lazy cache: the surface decomposed into a 2D grid of rational
     * bicubic Bezier patches via `decomposeNurbsSurfaceToRationalBezier
     * Patches`. Populated on first read by any consumer that needs the
     * patch grid; `undefined` until then. Phase 1: the surface is
     * immutable after construction, so the cache is set-once.
     */
    readonly cachedPatches?: readonly (readonly RationalBezierBicubicPatch[])[];
}

/**
 * ADR-127 — a NURBS surface of any degree from 1 to 11 in each
 * direction, by value. Not a face kind: it is only ever the surface of a
 * {@link TrimmedPatchFaceSurface} (a face of degree 3 or less in both
 * directions is a `nurbs-surface-bicubic`, raised exactly). Read-only:
 * nothing edits its net but a rigid or scaling transform.
 * @internal
 */
export interface NurbsSurfaceFaceSurface {
    /** Marks a NURBS surface of any degree. */ readonly kind: 'nurbs-surface';
    /** The surface, by value. */ readonly surface: NurbsSurface;
    /** Lazy cache: the Bézier decomposition at the surface's own degrees. */
    readonly cachedPatches?: readonly (readonly RationalBezierPatchGeneral[])[];
}

/**
 * ADR-026 Phase 4c (§4c.7) — a face that lies ON another face's
 * rail-pair surface.
 *
 * A `host-patch` face is the region of `S(u, v) + offset·N(u, v)`
 * bounded by its loops, where `S` is the rail-pair surface of the face
 * named by `hostFaceId`. It is the sub-face on the far side of a
 * `SurfaceTrim` ring: a window pane drawn on a curved wall, or a decal
 * imprinted on it. Such a face cannot be `ruled` in its own right (its
 * boundary is trims and host rulings, not a rail pair of its own), and
 * marking it `planar` is a lie that shows as a sag of the pane behind
 * the wall — the Phase 4 precedent this kind retires.
 *
 * **By-id reference, same contract as `SurfaceTrim`.** Validator rule 18
 * checks the host resolves, exposes a rail pair, and that every
 * boundary edge lies on it; `deleteEntities` cascades a deleted host to
 * its patches.
 *
 * **No chains.** The host is always a rail-pair face, never another
 * `host-patch`. A nested patch (a pane inside a pane) names the SAME
 * rail host — see {@link resolveRailHost}.
 * @internal
 */
export interface HostPatchFaceSurface {
    /** Marks a patch of another face's surface. */ readonly kind: 'host-patch';
    /** The rail-pair host whose surface this face lies on (never itself a `host-patch`). */
    readonly hostFaceId: string;
    /** Normal offset of the patch from the host surface; 0 for an imprint or a pane. */
    readonly offset: number;
}

/**
 * ADR-026 §G — a region of a rail-pair surface whose rails are NOT its
 * own boundary edges: the surface is carried by value.
 *
 * A `ruled` / `developable-bezier` face reads its surface off two of its
 * boundary half-edges. A Boolean that trims such a face cuts those edges
 * away, so the face that comes back carries the source's rail pair
 * itself (`rails`, see `math/RailPairSurface.ts`) and is bounded by
 * whatever loops the Boolean left: surviving rail arcs, rulings, section
 * arcs, and chord chains along the cut, all with their vertices on the
 * surface.
 *
 * **Parameter domain.** The face lies inside `[0, 1]²` of
 * `S(u, v) = (1 − v)·A(u) + v·B(u)`, and no loop crosses `u = 0` / `u = 1`.
 * On a closed band (both rails full turns) the rails are stored so their
 * start is a ruling the face does not cross — its seam edge, when the
 * face runs all the way round, or a ruling clear of it otherwise.
 *
 * **Orientation.** The face's front is `S_u × S_v`; its outer loop is
 * counter-clockwise in `(u, v)` and its inner loops clockwise.
 *
 * Validator rule 21 checks all of this (`TrimmedRail.ts`, lazy).
 * @internal
 */
export interface TrimmedRailFaceSurface {
    /** Marks a surface given by two rails, by value. */ readonly kind: 'trimmed-rail';
    /** The surface, by value. */
    readonly rails: RailPairValue;
    /** The kind of the face this surface came from. */
    readonly sourceKind: 'ruled' | 'developable-bezier';
}

/**
 * ADR-108 K4 — a region of a grid-kind surface (a tangent developable, a
 * rational bicubic patch, a NURBS surface) bounded by loops that are NOT
 * the surface's own domain boundary: what a Boolean leaves of such a face,
 * put back on its surface by the §G re-fit. The surface is carried by
 * value (`patch`, the grid descriptor itself; nothing in it refers to a
 * half-edge) and the loops are wherever the cut put them, every boundary
 * vertex on the surface.
 *
 * **Orientation.** The face's front is `S_u × S_v` and its outer loop is
 * counter-clockwise in `(u, v)`, unless `reversed`, in which case both are
 * the other way. (A grid surface cannot always be re-parameterized to face
 * the other way: a tangent developable `c(t) + s·c′(t)` reversed in `t`
 * keeps its orientation.)
 *
 * Validator rule 27 checks it (`TrimmedPatch.ts`, lazy).
 * @internal
 */
export interface TrimmedPatchFaceSurface {
    /** Marks a trimmed patch of a surface. */ readonly kind: 'trimmed-patch';
    /** The surface, by value. */
    readonly patch: TangentDevelopableFaceSurface | RationalBezierBicubicPatchFaceSurface | NurbsSurfaceBicubicFaceSurface
        | NurbsSurfaceFaceSurface;
    /** The face's front is `−(S_u × S_v)` (its outer loop clockwise in `(u, v)`). */
    readonly reversed: boolean;
}

/**
 * Type guard: is this face a {@link TrimmedPatchFaceSurface}?
 * @internal
 */
export function isTrimmedPatch(s: FaceSurface): s is TrimmedPatchFaceSurface {
    return s.kind === 'trimmed-patch';
}

/**
 * Type guard: is this face a {@link TrimmedRailFaceSurface}?
 * @internal
 */
export function isTrimmedRail(s: FaceSurface): s is TrimmedRailFaceSurface {
    return s.kind === 'trimmed-rail';
}

/**
 * Type guard: is this face a {@link HostPatchFaceSurface}?
 * @internal
 */
export function isHostPatch(s: FaceSurface): s is HostPatchFaceSurface {
    return s.kind === 'host-patch';
}

/**
 * Resolve the RAIL host a face's surface is evaluated on: a rail-pair
 * face is its own host; a `host-patch` resolves to the face it names
 * (one hop — chains are illegal, rule 18). Anything else, or a patch
 * whose host is missing or has no rail pair, returns `null`.
 *
 * This is what makes nesting cheap: a decal drawn on a pane looks up
 * the pane's rail host and names that, so every patch on a wall points
 * at the wall directly.
 * @internal
 */
export function resolveRailHost(
    face: { surface: FaceSurface },
    faces: ReadonlyMap<string, { surface: FaceSurface }>,
): { surface: RuledFaceSurface | DevelopableBezierSurface } | null {
    const s = face.surface;
    if (hasRails(s)) return face as { surface: RuledFaceSurface | DevelopableBezierSurface };
    if (!isHostPatch(s)) return null;
    const host = faces.get(s.hostFaceId);
    if (!host || !hasRails(host.surface)) return null;
    return host as { surface: RuledFaceSurface | DevelopableBezierSurface };
}

/**
 * Type guard: is this face a {@link RuledChainFaceSurface}?
 * @internal
 */
export function isRuledChain(s: FaceSurface): s is RuledChainFaceSurface {
    return s.kind === 'ruled-chain';
}

/**
 * Type guard: is this face a ruled surface (as opposed to planar
 * or developable-bezier)?
 * @internal
 */
export function isRuledSurface(s: FaceSurface): s is RuledFaceSurface {
    return s.kind === 'ruled';
}

/**
 * Type guard: is this face a developable (1, 3) Bezier patch?
 * @internal
 */
export function isDevelopableBezier(s: FaceSurface): s is DevelopableBezierSurface {
    return s.kind === 'developable-bezier';
}

/**
 * Type guard: is this face a tangent-developable surface (ADR-031 F5c)?
 * @internal
 */
export function isTangentDevelopable(s: FaceSurface): s is TangentDevelopableFaceSurface {
    return s.kind === 'tangent-developable';
}

/**
 * Type guard: is this face a rational bicubic Bezier patch (ADR-009
 * F5a Phase 3d-kernel)?
 * @internal
 */
export function isRationalBezierBicubicPatchFace(
    s: FaceSurface,
): s is RationalBezierBicubicPatchFaceSurface {
    return s.kind === 'rational-bezier-bicubic-patch';
}

/**
 * Type guard: is this face a single-source NURBS surface (ADR-035
 * Phase 1)?
 * @internal
 */
export function isNurbsSurfaceBicubicFace(
    s: FaceSurface,
): s is NurbsSurfaceBicubicFaceSurface {
    return s.kind === 'nurbs-surface-bicubic';
}

/**
 * ADR-031 F5c-kernel — bridge between the kernel's face-surface
 * descriptor (`kind: 'tangent-developable'`) and the math substrate's
 * surface descriptor (`type: 'tangent-developable'`). The kernel uses
 * `kind` for its FaceSurface tag-union convention; the math substrate
 * uses `type` for the curve-and-surface tag-union convention. The two
 * naming schemes are independent and both are load-bearing for type
 * narrowing, so we bridge with this small adaptor.
 *
 * §8 extension: `directrix` may be any of `BezierCurve`,
 * `RationalBezierCubic`, or `NurbsCurveCubic`. The math substrate
 * dispatches on the directrix's tag (`type` for the two Bezier
 * variants, `degree + knots` shape for NURBS) so the bridge is a
 * pass-through.
 * @internal
 */
export function faceSurfaceToMathSurface(
    s: TangentDevelopableFaceSurface,
): {
    type: 'tangent-developable';
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic;
    sRange: readonly [number, number];
} {
    return {
        type: 'tangent-developable',
        directrix: s.directrix,
        sRange: s.rulingRange,
    };
}

/**
 * ADR-009 F5a Phase 3d-kernel — bridge between the kernel's face-surface
 * descriptor (`kind: 'rational-bezier-bicubic-patch'`) and the math
 * substrate's patch type (`type: 'rational-bezier-bicubic'`, defined
 * in `RationalBezierSurfaceMath.ts`). The kernel uses `kind` for the
 * `FaceSurface` tag-union convention; the math substrate uses `type`
 * for the curve-and-surface tag-union convention. Both naming schemes
 * are load-bearing for type narrowing, so we bridge with this small
 * adaptor — mirrors `faceSurfaceToMathSurface` for tangent-developable.
 *
 * The returned object shares array references (`controls`, `weights`)
 * with the input: the math substrate functions are read-only with
 * respect to those arrays, so no defensive copy is needed.
 * @internal
 */
export function rationalBezierBicubicPatchFaceToMathPatch(
    s: RationalBezierBicubicPatchFaceSurface,
): RationalBezierBicubicPatch {
    return {
        type: 'rational-bezier-bicubic',
        controls: s.controls,
        weights: s.weights,
    };
}

/**
 * ADR-035 — bridge between the kernel's NURBS surface face descriptor
 * (`kind: 'nurbs-surface-bicubic'`) and the math substrate's NURBS
 * surface type (`NurbsSurfaceBicubic` from `NurbsSurfaceMath.ts`). The
 * kernel uses `kind` for its FaceSurface tag-union convention; the math
 * substrate uses bare shape (no leading tag) for its NURBS surface type.
 * The face descriptor stores the entire math-substrate surface as its
 * `surface` field, so this bridge is a trivial accessor — provided as a
 * named function for symmetry with `faceSurfaceToMathSurface` and
 * `rationalBezierBicubicPatchFaceToMathPatch`.
 *
 * The returned object shares array references (`controls`, `weights`,
 * `knotsU`, `knotsV`) with the input: the math substrate functions are
 * read-only with respect to those arrays, so no defensive copy is
 * needed.
 * @internal
 */
export function faceSurfaceToMathNurbsSurface(
    s: NurbsSurfaceBicubicFaceSurface,
): NurbsSurfaceBicubic {
    return s.surface;
}

/**
 * Type guard: does this face surface expose a `(railA, railB)` pair?
 *
 * Returns `true` for both `RuledFaceSurface` and
 * `DevelopableBezierSurface`. Used by call sites that operate on
 * rails generically — strip tessellation, midpoint computation,
 * twin-flip on face reversal, curve-agnostic analysis (Gaussian
 * curvature, developability, R² unfold) — because these only sample
 * via `sampleHalfEdgeUniform`, which already handles arc and Bezier
 * rails uniformly.
 *
 * Sites that need to distinguish ruled from developable-bezier
 * (e.g. mutation paths that don't yet know how to preserve the
 * bezier descriptor) keep using `isRuledSurface` directly.
 * @internal
 */
export function hasRails(
    s: FaceSurface,
): s is RuledFaceSurface | DevelopableBezierSurface {
    return s.kind === 'ruled' || s.kind === 'developable-bezier';
}

/**
 * ADR-003: create a ruled surface descriptor for a quad face.
 *
 * Rail-orientation rules (in priority order):
 *
 * 1. **Curve-type constraint** (hard, from the validator). A ruled
 *    surface's rulings MUST be straight lines — the validator rejects
 *    any non-line edge in a non-rail boundary slot. When exactly one
 *    of the two opposite-edge pairs is all-line, that pair MUST be the
 *    rulings (the OTHER pair becomes the rails) regardless of geometry.
 *    Without this guard, a quad with `[line, arc, line, arc]` (the
 *    canonical Offset-of-arc-bounded-face side strip) gets rails on
 *    the lines and arcs in the ruling slots.
 *
 * 2. **Twist heuristic**. For an all-line quad,
 *    both rail orientations are structurally valid. Pick the one whose
 *    rulings have smaller dihedral variance — the "less twisted"
 *    surface. For flat quads both assignments are equivalent.
 *
 * 3. **Topological default**. Fall back to rails on edges[0]+edges[2].
 *
 * The `grainBias` parameter (0.0–1.0) controls the twist heuristic in
 * the all-line case:
 * - 0.0 = always pick the less twisted assignment (minimize K)
 * - 1.0 = always pick edges[0]+edges[2] (topological default)
 * - 0.5 = balanced (default)
 *
 * Returns planar if the edges array doesn't have exactly 4 elements
 * OR if neither orientation has all-line rulings (3+ curved edges).
 * @internal
 */
export function makeQuadRuledSurface(
    edges: HalfEdge[],
    grainBias: number = 0,
): FaceSurface {
    if (edges.length !== 4) return { kind: 'planar' };

    // ADR-026 Phase 4 — a `SurfaceTrim` boundary edge can be neither a
    // straight ruling (it follows the host surface, so the validator's
    // "rulings must be straight" rule would reject it in a ruling slot)
    // nor a usefully-tessellated rail (face tessellation samples rails
    // without a mesh handle, degrading a trim rail to its chord). A quad
    // whose boundary carries a `SurfaceTrim` therefore records as
    // `planar`: its curvature is carried by the EDGE descriptors (the
    // trims), and the interior is the same chord-approximation ADR-026
    // §1 already accepts for inner-loop regions. This keeps the inscribed
    // window plug on a curved wall validator-clean without making its
    // interior depend on trim-rail-as-chord analysis.
    if (edges.some((e) => isSurfaceTrim(e.curve))) return { kind: 'planar' };
    // ADR-106 — likewise an edge read off surfaces by value: no ruling, no rail this face reads.
    if (edges.some((e) => isByValueSurfaceBorne(e.curve))) return { kind: 'planar' };
    // Curve-type constraint — see priority 1 in the JSDoc above. Every
    // curved kind left (an arc, an ellipse, any of the four Bezier kinds)
    // is a rail, never a ruling: only a line is straight.
    const isLineEdge = (he: HalfEdge): boolean => he.curve.type === 'line';
    const rulings02AreLines = isLineEdge(edges[1]) && isLineEdge(edges[3]);
    const rulings13AreLines = isLineEdge(edges[0]) && isLineEdge(edges[2]);

    if (rulings02AreLines && !rulings13AreLines) {
        // Only rails={0,2} produces straight rulings.
        return { kind: 'ruled', railA: edges[0], railB: edges[2] };
    }
    if (rulings13AreLines && !rulings02AreLines) {
        // Only rails={1,3} produces straight rulings.
        return { kind: 'ruled', railA: edges[1], railB: edges[3] };
    }
    if (!rulings02AreLines && !rulings13AreLines) {
        // 3+ curved edges — can't be a ruled quad. Fall back to planar
        // (the caller's loop is structurally outside the ruled-quad
        // class; validator rule for ruled surfaces won't fire).
        return { kind: 'planar' };
    }

    // Both orientations have all-line rulings (i.e., a 4-line / planar
    // quad). Use the twist heuristic to disambiguate.
    if (grainBias < 1.0) {
        const twist02 = computeTwistMetric(edges[0], edges[2]);
        const twist13 = computeTwistMetric(edges[1], edges[3]);

        if (twist02 !== null && twist13 !== null && twist02 !== twist13) { // null: unmeasured, default pairing
            const threshold = grainBias * Math.max(twist02, twist13);
            if (twist13 < twist02 - threshold) {
                return { kind: 'ruled', railA: edges[1], railB: edges[3] };
            }
        }
    }

    return {
        kind: 'ruled',
        railA: edges[0],
        railB: edges[2],
    };
}

/**
 * Compute a twist metric for a pair of opposite edges used as rails.
 * Returns 0 for flat quads, more for twisted ones, null if unresolved.
 *
 * The metric is the squared distance between the midpoints of the
 * two "ruling" edges (the other pair of opposite edges). For a flat
 * quad, the rulings connect corresponding rail points in the same
 * plane, so this measures how far the quad departs from planarity
 * in the ruling direction. The assignment with the smaller twist
 * produces a surface closer to developable.
 */
function computeTwistMetric(railA: HalfEdge, railB: HalfEdge): number | null {
    // Get the four corner vertices
    const a0 = railA.twin?.vertex?.position;
    const a1 = railA.vertex?.position;
    const b0 = railB.twin?.vertex?.position;
    const b1 = railB.vertex?.position;

    if (!a0 || !a1 || !b0 || !b1) return null;

    // For this rail assignment, the rulings connect a0↔b1 and a1↔b0
    // (opposite corners). Compute the distance between the midpoints
    // of these two rulings — if they coincide, the quad is planar.
    const mid1 = new Vector3().addVectors(a0, b1).multiplyScalar(0.5);
    const mid2 = new Vector3().addVectors(a1, b0).multiplyScalar(0.5);

    return mid1.distanceToSquared(mid2);
}

// --- Serialization ---

/**
 * JSON sub-shapes for the three admitted directrix types of a
 * tangent-developable face surface (ADR-031 F5c-kernel §7 + §8). Each
 * variant has a discriminating `type` tag matching the runtime
 * dispatch convention used in `TangentDevelopableMath.ts`.
 *
 * Backwards-compat: the previous bare-Bezier shape (a `directrix`
 * field of type `[[number, number, number], ...]` without a `type`
 * tag) is still admitted by `faceSurfaceFromJSON` as a legacy alias
 * for `{ type: 'bezier-cubic', controls: [...] }`.
 * @internal
 */
export type TangentDevelopableDirectrixJSON =
    | {
        /** Marks a cubic Bézier directrix. */ readonly type: 'bezier-cubic';
        /** The four control points, as `[x, y, z]`. */ readonly controls: readonly [
            [number, number, number],
            [number, number, number],
            [number, number, number],
            [number, number, number],
        ];
    }
    | {
        /** Marks a rational cubic Bézier directrix. */ type: 'rational-bezier-cubic';
        /** The four control points, as `[x, y, z]`. */ controls: [
            [number, number, number],
            [number, number, number],
            [number, number, number],
            [number, number, number],
        ];
        /** One positive weight for each control point. */ readonly weights: readonly [number, number, number, number];
    }
    | {
        /** Marks a cubic NURBS directrix. */ type: 'nurbs-cubic';
        /** The control points, as `[x, y, z]`. */ controls: [number, number, number][];
        /** One positive weight for each control point. */ readonly weights: readonly number[];
        /** The clamped knot vector. */ readonly knots: readonly number[];
    };

/**
 * JSON shape for the tangent-developable face surface (ADR-031 F5c-kernel).
 *
 * @internal
 */
export interface TangentDevelopableFaceSurfaceJSON {
    /** Marks a tangent developable. */ readonly kind: 'tangent-developable';
    /**
     * Directrix descriptor with explicit `type` discriminator. The
     * three admitted directrix types each have a distinct JSON shape
     * mirroring their kernel-side representation.
     */
    readonly directrix: TangentDevelopableDirectrixJSON;
    /** Ruling parameter range `[s_min, s_max]`. */
    readonly sRange: readonly [number, number];
}

/** JSON shape for the rational bicubic Bezier patch face surface
 * (ADR-009 F5a Phase 3d-kernel). The 16 controls are serialized as
 * `[x, y, z]` triples in the same row-major order as the in-memory
 * representation (`controls[i * 4 + j]`); weights mirror that order
 * exactly.
 * @internal
 */
export interface RationalBezierBicubicPatchFaceSurfaceJSON {
    /** Marks a rational bicubic Bézier patch. */ readonly kind: 'rational-bezier-bicubic-patch';
    /** 16 control points as `[x, y, z]` triples (row-major). */
    readonly controls: readonly [number, number, number][];
    /** 16 weight scalars (row-major). */
    readonly weights: readonly number[];
}

/**
 * JSON shape for the NURBS surface face (ADR-035 Phase 1).
 *
 * Stores `countU`, `countV`, `controls` (row-major `[x, y, z]` triples
 * of length `countU * countV`), `weights` (length `countU * countV`),
 * `knotsU` (length `countU + 4`), and `knotsV` (length `countV + 4`).
 * Degrees are implicitly 3 (bicubic-only per F5a Phase 3d math
 * substrate) and not serialized. The cached Bezier-patch decomposition
 * (`cachedPatches`) is NOT serialized — it is rederived lazily from the
 * NURBS source on first consumer access.
 * @internal
 */
export interface NurbsSurfaceBicubicFaceSurfaceJSON {
    /** Marks a bicubic NURBS surface. */ readonly kind: 'nurbs-surface-bicubic';
    /** Number of control points in the u-direction (>= 4). */
    readonly countU: number;
    /** Number of control points in the v-direction (>= 4). */
    readonly countV: number;
    /** `countU * countV` controls as `[x, y, z]` triples (row-major). */
    readonly controls: readonly [number, number, number][];
    /** `countU * countV` weight scalars (row-major). */
    readonly weights: readonly number[];
    /** Clamped knot vector in u (length `countU + 4`). */
    readonly knotsU: readonly number[];
    /** Clamped knot vector in v (length `countV + 4`). */
    readonly knotsV: readonly number[];
}

/**
 * JSON shape for {@link NurbsSurfaceFaceSurface} (ADR-127): the
 * bicubic shape with its degrees, and knots of length
 * `count + degree + 1`.
 * @internal
 */
export interface NurbsSurfaceFaceSurfaceJSON {
    /** Marks a NURBS surface of any degree. */ readonly kind: 'nurbs-surface';
    /** The degree in u, from 1 to 11. */ readonly degreeU: number;
    /** The degree in v, from 1 to 11. */ readonly degreeV: number;
    /** The number of control points in u. */ readonly countU: number;
    /** The number of control points in v. */ readonly countV: number;
    /** `countU * countV` control points as `[x, y, z]`, row-major. */ readonly controls: readonly [number, number, number][];
    /** `countU * countV` weights, row-major. */ readonly weights: readonly number[];
    /** The clamped knot vector in u, of length `countU + degreeU + 1`. */ readonly knotsU: readonly number[];
    /** The clamped knot vector in v, of length `countV + degreeV + 1`. */ readonly knotsV: readonly number[];
}

/**
 * JSON shape: half-edge references are serialized as ID strings.
 *
 * @internal
 */
export type FaceSurfaceJSON =
    | {
        /** Marks a flat face. */ readonly kind: 'planar' }
    | {
        /** Marks a ruled surface. */ kind: 'ruled';
        /** The id of the boundary half-edge that is the first rail. */ readonly railA: string;
        /** The id of the boundary half-edge that is the second rail. */ readonly railB: string;
    }
    | {
        /** Marks a developable surface between two Bézier rails. */ kind: 'developable-bezier';
        /** The id of the boundary half-edge that is the first rail. */ railA: string;
        /** The id of the boundary half-edge that is the second rail. */ railB: string;
    }
    | {
        /** Marks a ruled face of many straight sides. */ kind: 'ruled-chain';
        /** The id of the boundary half-edge that is the first ruling. */ readonly rulingA: string;
        /** The id of the boundary half-edge that is the second ruling. */ readonly rulingB: string;
    }
    | TangentDevelopableFaceSurfaceJSON
    | RationalBezierBicubicPatchFaceSurfaceJSON
    | NurbsSurfaceBicubicFaceSurfaceJSON
    | HostPatchFaceSurfaceJSON
    | TrimmedRailFaceSurfaceJSON
    | TrimmedPatchFaceSurfaceJSON;

/**
 * JSON shape for {@link TrimmedPatchFaceSurface}: the grid surface's own
 * JSON, and the side it faces.
 * @internal
 */
export interface TrimmedPatchFaceSurfaceJSON {
    /** Marks a trimmed patch of a surface. */ readonly kind: 'trimmed-patch';
    /** The patch's surface, in its own serialized form. */ readonly patch: TangentDevelopableFaceSurfaceJSON | RationalBezierBicubicPatchFaceSurfaceJSON | NurbsSurfaceBicubicFaceSurfaceJSON
        | NurbsSurfaceFaceSurfaceJSON;
    /** Whether the face's front is the back of the surface (`S_v × S_u`) and its outer loop runs clockwise in `(u, v)`. */ readonly reversed: boolean;
}

/**
 * JSON shape for {@link TrimmedRailFaceSurface}: the rails by value.
 * @internal
 */
export interface TrimmedRailFaceSurfaceJSON {
    /** Marks a surface given by two rails, by value. */ readonly kind: 'trimmed-rail';
    /** The first rail, by value. */ readonly railA: RailCurveValueJSON;
    /** The second rail, by value. */ readonly railB: RailCurveValueJSON;
    /** The kind of surface the rails were cut from. */ readonly sourceKind: 'ruled' | 'developable-bezier';
}

/**
 * JSON shape for {@link HostPatchFaceSurface}. The host is a plain face
 * id (it already is one in memory), so the JSON is the value itself.
 * @internal
 */
export interface HostPatchFaceSurfaceJSON {
    /** Marks a patch of another face's surface. */ readonly kind: 'host-patch';
    /** The id of the face whose surface the patch lies on. */ readonly hostFaceId: string;
    /** How far the patch stands off the host surface along its normal. */ readonly offset: number;
}

/** @internal */
export function faceSurfaceToJSON(s: FaceSurface): FaceSurfaceJSON {
    if (s.kind === 'planar') return { kind: 'planar' };
    if (s.kind === 'host-patch') return { ...s };
    if (s.kind === 'trimmed-patch') {
        return {
            kind: 'trimmed-patch',
            patch: s.patch.kind === 'nurbs-surface'
                ? nurbsSurfaceToJSON(s.patch)
                : faceSurfaceToJSON(s.patch) as TrimmedPatchFaceSurfaceJSON['patch'],
            reversed: s.reversed,
        };
    }
    if (s.kind === 'trimmed-rail') {
        return {
            kind: 'trimmed-rail',
            railA: railValueToJSON(s.rails.railA),
            railB: railValueToJSON(s.rails.railB),
            sourceKind: s.sourceKind,
        };
    }
    if (s.kind === 'ruled-chain') {
        return { kind: 'ruled-chain', rulingA: s.rulingA.id, rulingB: s.rulingB.id };
    }
    if (s.kind === 'developable-bezier') {
        return {
            kind: 'developable-bezier',
            railA: s.railA.id,
            railB: s.railB.id,
        };
    }
    if (isGridSurface(s)) return gridSurfaceToJSON(s);
    return {
        kind: 'ruled',
        railA: s.railA.id,
        railB: s.railB.id,
    };
}

/**
 * Resolve a FaceSurfaceJSON back into a FaceSurface, looking up
 * half-edge references in the given map. Missing rails fall back to
 * planar — this is defensive, not expected in well-formed data.
 *
 * Backward compatibility: old JSON files may include a `ruling` field
 * which is accepted and silently ignored.
 * @internal
 */
export function faceSurfaceFromJSON(
    data: FaceSurfaceJSON & { ruling?: string },
    halfEdges: Map<string, HalfEdge>,
): FaceSurface {
    if (data.kind === 'planar') return { kind: 'planar' };
    if (data.kind === 'host-patch') {
        // By-id, like `SurfaceTrim`: resolved at use (the host may not be
        // deserialized yet). Rule 18 reports a dangling or malformed id.
        return { ...data, offset: data.offset ?? 0 };
    }
    if (data.kind === 'trimmed-patch') {
        // The grid surface is its own JSON (no half-edge references); a
        // corrupt one (or one nested past any writer's) falls back to planar, like every other kind here.
        if (data.patch?.kind === 'nurbs-surface') {
            const general = nurbsSurfaceFromJSON(data.patch);
            return general ? { kind: 'trimmed-patch', patch: general, reversed: data.reversed === true } : { kind: 'planar' };
        }
        const patch = (data.patch && readNested((p) => faceSurfaceFromJSON(p, halfEdges), data.patch)) || { kind: 'planar' as const };
        if (patch.kind !== 'tangent-developable' && patch.kind !== 'rational-bezier-bicubic-patch'
            && patch.kind !== 'nurbs-surface-bicubic') return { kind: 'planar' };
        return { kind: 'trimmed-patch', patch, reversed: data.reversed === true };
    }
    if (data.kind === 'trimmed-rail') {
        // Corrupt rails fall back to planar, like every other kind here.
        const railA = railValueFromJSON(data.railA);
        const railB = railValueFromJSON(data.railB);
        if (!railA || !railB) return { kind: 'planar' };
        return {
            kind: 'trimmed-rail',
            rails: { railA, railB },
            sourceKind: data.sourceKind === 'developable-bezier' ? 'developable-bezier' : 'ruled',
        };
    }
    if (data.kind === 'ruled-chain') {
        const rulingA = halfEdges.get(data.rulingA);
        const rulingB = halfEdges.get(data.rulingB);
        if (!rulingA || !rulingB) return { kind: 'planar' };
        return { kind: 'ruled-chain', rulingA, rulingB };
    }
    if (data.kind === 'developable-bezier') {
        const railA = halfEdges.get(data.railA);
        const railB = halfEdges.get(data.railB);
        if (!railA || !railB) return { kind: 'planar' };
        return { kind: 'developable-bezier', railA, railB };
    }
    if (isGridSurfaceJSON(data)) return gridSurfaceFromJSON(data);
    const railA = halfEdges.get(data.railA);
    const railB = halfEdges.get(data.railB);
    if (!railA || !railB) {
        // Missing rail references — surface data is corrupt. Fall back
        // to planar rather than crashing the whole deserialization.
        return { kind: 'planar' };
    }
    return {
        kind: 'ruled',
        railA,
        railB,
    };
}
