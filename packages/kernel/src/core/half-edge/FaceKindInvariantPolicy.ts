/**
 * ADR-043 Phase A + B — face-kind invariant-preserving edit policies.
 *
 * The kernel admits six `FaceSurface` variants (planar, ruled,
 * developable-bezier, tangent-developable, rational-bezier-bicubic-patch,
 * nurbs-surface-bicubic) and roughly nine topology-edit kinds (translate
 * vertex / edge / face, rotate face, split-by-edge, split-by-loop, merge
 * across edge, delete-edge, collapse-edge). The product is a 6 × 9 cell
 * matrix; many cells silently corrupt today (drag a planar corner out of
 * plane → face stays `kind: 'planar'` but is no longer geometrically
 * planar; drag a developable-bezier rail control → Lang–Röschel ladder
 * silently breaks until the next save).
 *
 * The unified API in this module is the kernel's pre-edit analysis
 * gate. Each face kind ships a {@link FaceKindInvariantPolicy} that
 * inspects the (face, edit) pair BEFORE the edit is applied and
 * returns an {@link EditAnalysis} describing:
 *
 *  - Whether the post-edit face still satisfies its kind's invariants.
 *  - Which invariants would break (with severity + diagnostic magnitude).
 *  - Whether to `permit`, `confirm` (modal), or `reject` the edit.
 *  - Plain-language explanation for the UI.
 *  - Optional {@link EditProposal}s — auto-fix transforms the caller may
 *    offer alongside the confirmation (e.g. "auto-triangulate to keep
 *    the face planar").
 *
 * **This module ANALYZES edits; it does NOT apply them.** Phase C
 * lands the mutation paths that consume `analyzeEditOnFace`. The
 * policies are pure inspectors — the kernel mutation API is unchanged
 * by Phases A and B.
 *
 * All six policies are fully implemented:
 *
 *  - Phase A (2026-05-12): planar, ruled, developable-bezier,
 *    tangent-developable (Tier 1 per ADR-038).
 *  - Phase B (2026-05-12): rational-bezier-bicubic-patch,
 *    nurbs-surface-bicubic (Tier 2 per ADR-038).
 *
 * @see ADR-043
 * @see ADR-038
 * @see ADR-041
 */

import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from './HalfEdgeMesh';
import type { FaceSurfaceKind } from './FaceSurface';
import { PLANAR_POLICY } from './policies/PlanarPolicy';
import { RULED_POLICY } from './policies/RuledPolicy';
import { RULED_CHAIN_POLICY } from './policies/RuledChainPolicy';
import { DEVELOPABLE_BEZIER_POLICY } from './policies/DevelopableBezierPolicy';
import { TANGENT_DEVELOPABLE_POLICY } from './policies/TangentDevelopablePolicy';
import { RATIONAL_BEZIER_BICUBIC_PATCH_POLICY } from './policies/RationalBezierBicubicPatchPolicy';
import { NURBS_SURFACE_BICUBIC_POLICY } from './policies/NurbsSurfaceBicubicPolicy';
import { HOST_PATCH_POLICY } from './HostPatchCore';
import { TRIMMED_RAIL_POLICY } from './TrimmedRailCore';
import { TRIMMED_PATCH_POLICY } from './TrimmedPatchCore';

/**
 * Discriminated union of topology edits that can target a face's
 * boundary or interior. Each variant is the kernel's normalized form
 * of a user gesture (translate, split, merge, etc.); each policy
 * dispatches on `kind` to determine the analysis.
 *
 * The nine listed edits cover the kernel's existing mutation surface
 * one-to-one — there is no analog for tool-only synthesis ops
 * (`extrudeFace`, `makeFaceEdge`, `filletEdgePair`) because those
 * produce NEW faces; ADR-034's `NonManifoldSanitizer` handles
 * fresh-face authoring, ADR-043 handles edits to existing faces.
 * @internal
 */
export type TopologyEdit =
    | {
        kind: 'translate-vertex';
        vertex: Vertex;
        delta: Vector3;
        /**
         * The mesh the whole gesture makes (every vertex it moves, not
         * only `vertex`), for a policy that judges the face after the
         * edit (`RuledPolicy`'s developability guard). Lazy: a policy
         * that does not need it never builds it. Omitted, such a policy
         * judges the edit without its result, as before the guard.
         */
        after?: () => HalfEdgeMesh | null;
    }
    | { kind: 'translate-edge'; edge: HalfEdge; delta: Vector3; after?: () => HalfEdgeMesh | null }
    | { kind: 'translate-face'; face: Face; delta: Vector3 }
    | {
        kind: 'rotate-face';
        face: Face;
        axis: Vector3;
        pivot: Vector3;
        angle: number;
    }
    | { kind: 'split-face-by-edge'; face: Face; fromV: Vertex; toV: Vertex }
    | { kind: 'split-face-by-loop'; face: Face; innerLoopVertices: Vertex[] }
    | { kind: 'merge-faces-across-edge'; edge: HalfEdge }
    | { kind: 'delete-edge'; edge: HalfEdge }
    | { kind: 'collapse-edge'; edge: HalfEdge };

/**
 * The discriminator of a {@link TopologyEdit}. Each policy dispatches
 * on this tag (and inspects the variant's payload) to decide whether
 * the edit preserves its kind's invariants.
 * @internal
 */
export type TopologyEditKind = TopologyEdit['kind'];

/**
 * The named invariants a face's kind can carry. Each face surface
 * kind subscribes to its own subset:
 *
 *  - `planar` → `planarity`, `manifold-topology`.
 *  - `ruled` → `bilinear-ruled`, `boundary-edge-curve-consistency`,
 *      `manifold-topology`, and `ruled-developable` while the face is
 *      developable (a cylinder, a cone, a flat or torsal face).
 *  - `developable-bezier` → `lang-roschel-developable`,
 *      `rail-bezier-degree-cubic`, `bilinear-ruled` (a developable
 *      Bezier IS a ruled patch), `manifold-topology`.
 *  - `tangent-developable` → `tangent-developable-construction`,
 *      `manifold-topology`.
 *  - `rational-bezier-bicubic-patch` → `bicubic-patch-well-formedness`,
 *      `manifold-topology`.
 *  - `nurbs-surface-bicubic` → `nurbs-surface-well-formedness`,
 *      `manifold-topology`.
 *  - `host-patch` (ADR-026 §4c.7) → `host-surface-incidence`,
 *      `boundary-edge-curve-consistency`, `manifold-topology`.
 * @internal
 */
export type Invariant =
    | 'planarity'
    | 'bilinear-ruled'
    /** A `ruled` face that was developable stays developable (torsal). */
    | 'ruled-developable'
    | 'lang-roschel-developable'
    | 'rail-bezier-degree-cubic'
    | 'tangent-developable-construction'
    | 'bicubic-patch-well-formedness'
    | 'nurbs-surface-well-formedness'
    | 'boundary-edge-curve-consistency'
    | 'host-surface-incidence'
    /** ADR-026 §G — a `trimmed-rail` face's boundary stays on the rail-pair
     * surface the face carries. */
    | 'rail-surface-incidence'
    /** ADR-108 K4 — a `trimmed-patch` face's boundary stays on the grid
     * surface the face carries. */
    | 'patch-surface-incidence'
    | 'manifold-topology';

/**
 * A single invariant violation. The UI groups these by `invariant` to
 * surface a coherent diagnostic for the user (e.g. "this drag breaks
 * developability by residual 0.024 at rung 1"). Two severity bands:
 *
 *  - `'warning'` — the post-edit face is geometrically wrong by the
 *    listed magnitude but the kernel CAN still apply the edit if the
 *    user confirms (the face is re-tagged or the wrongness is
 *    accepted). Drives the default `'confirm'` permitted policy.
 *  - `'error'` — the post-edit face would be ill-defined (e.g.
 *    tangent-developable directrix would have a zero-speed sample).
 *    Drives the default `'reject'` permitted policy.
 * @internal
 */
export interface ConstraintViolation {
    invariant: Invariant;
    severity: 'warning' | 'error';
    /**
     * Quantitative diagnostic for the UI. For `planarity`, the
     * out-of-plane distance in world units; for
     * `lang-roschel-developable`, the worst dimensionless ratio across
     * rungs; for `tangent-developable-construction`, the minimum
     * directrix tangent magnitude observed. Optional — some
     * violations carry only a qualitative explanation.
     */
    magnitude?: number;
    /** Human-readable detail for the modal. */
    detail: string;
}

/**
 * Auto-fix transform the UI can offer alongside a `'confirm'` modal.
 *
 * Each proposal has an `id` (stable, for analytics / "don't show
 * again" preferences), a `label` (button text), and a
 * `transformedEdit` — the rewritten {@link TopologyEdit} that, if
 * applied, preserves the kind's invariants. The kernel applies the
 * transformed edit through the same mutation path as the original
 * edit; the policy's job is only to compute it.
 *
 * Examples:
 *
 *  - On a planar face's out-of-plane vertex translate:
 *    `auto-triangulate` → split the face into coplanar triangles
 *    before applying the translate.
 *  - On a developable-bezier rail-control translate with large
 *    residual: `accept-as-ruled` → first re-tag the face as `ruled`
 *    (drop the developability invariant), then apply the original
 *    translate. The transformed edit is the SAME translate; the
 *    policy notes that the kind would change.
 *
 * For Phase A the kernel cannot APPLY transformed edits (that's Phase B
 * / C); the proposals are exposed for the consumer to plumb later.
 * @internal
 */
export interface EditProposal {
    /** Stable id (kebab-case, e.g. `auto-triangulate`). Stays consistent for analytics. */
    id: string;
    /** Human-readable button label. */
    label: string;
    /**
     * The transformed edit that, if applied through the kernel's
     * mutation path, preserves the kind's invariants. May be the
     * same edit shape as the input (e.g. when the proposal only
     * re-tags the face) or a different edit shape (e.g. when the
     * proposal interleaves a triangulation before the translate).
     */
    transformedEdit: TopologyEdit;
}

/**
 * The outcome of analyzing an edit against a face's invariants.
 *
 * Three top-level decisions:
 *
 *  - `'permit'` — the kernel applies the edit unchanged; broken
 *    invariants (if any) are diagnostic warnings only.
 *  - `'confirm'` — the kernel SHOULD surface a modal showing the
 *    user `userExplanation` + the optional `proposals`. Default
 *    when severity is `'warning'`.
 *  - `'reject'` — the kernel refuses the edit. Default when severity
 *    is `'error'`.
 *
 * `resultKind` carries the post-edit face kind — usually the same as
 * the pre-edit kind, but may differ if the user accepts a proposal
 * that re-tags (e.g. planar → ruled, developable-bezier → ruled).
 * @internal
 */
export interface EditAnalysis {
    /** What `FaceSurface.kind` the face will have after the edit applies. */
    resultKind: FaceSurfaceKind;
    /** Any invariants of the pre-edit face the edit would violate. */
    brokenInvariants: ConstraintViolation[];
    /** Kernel verdict — apply, surface a confirmation, or refuse. */
    permitted: 'permit' | 'confirm' | 'reject';
    /** Plain-language explanation for the UI modal. */
    userExplanation: string;
    /**
     * Optional auto-fix proposals the UI may offer alongside the
     * confirmation. Each carries its own transformed edit.
     */
    proposals?: EditProposal[];
}

/**
 * Each `FaceSurface.kind` ships an implementation of this interface.
 * The policy is a pure function from `(face, edit, mesh)` to an
 * {@link EditAnalysis} — no kernel mutation, no UI side effects.
 *
 * The mesh argument is passed for two narrow purposes:
 *  - Walking adjacent half-edges / faces (e.g. to inspect the
 *    other side of a `merge-faces-across-edge` edit).
 *  - Reading shared invariants (e.g. confirming a corner vertex is
 *    incident to this face).
 *
 * Policies MAY NOT call mesh mutation methods. The contract is enforced
 * at review time; nothing here prevents it physically.
 * @internal
 */
export interface FaceKindInvariantPolicy {
    /** The face surface kind this policy handles. */
    readonly kind: FaceSurfaceKind;
    /**
     * Analyze the proposed edit against the face's invariants and
     * return the verdict.
     */
    analyzeEdit(
        face: Face,
        edit: TopologyEdit,
        mesh: HalfEdgeMesh,
    ): EditAnalysis;
}

/**
 * Registry — one {@link FaceKindInvariantPolicy} per
 * {@link FaceSurfaceKind}. All six policies are fully implemented
 * (Tier 1 in Phase A, Tier 2 in Phase B per ADR-043 + ADR-038).
 * @internal
 */
export const POLICIES: Record<FaceSurfaceKind, FaceKindInvariantPolicy> = {
    'planar': PLANAR_POLICY,
    'ruled': RULED_POLICY,
    'ruled-chain': RULED_CHAIN_POLICY,
    'developable-bezier': DEVELOPABLE_BEZIER_POLICY,
    'tangent-developable': TANGENT_DEVELOPABLE_POLICY,
    'rational-bezier-bicubic-patch': RATIONAL_BEZIER_BICUBIC_PATCH_POLICY,
    'nurbs-surface-bicubic': NURBS_SURFACE_BICUBIC_POLICY,
    'host-patch': HOST_PATCH_POLICY,
    'trimmed-rail': TRIMMED_RAIL_POLICY,
    'trimmed-patch': TRIMMED_PATCH_POLICY,
};

/**
 * Convenience entry point — looks up the policy for the face's kind
 * and calls `analyzeEdit`. The thin wrapper exists so call sites
 * never repeat the registry lookup (and the policy can evolve to
 * include cross-kind dispatch in a later phase without touching every
 * caller).
 * @internal
 */
export function analyzeEditOnFace(
    face: Face,
    edit: TopologyEdit,
    mesh: HalfEdgeMesh,
): EditAnalysis {
    const kind = face.surface.kind;
    const policy = POLICIES[kind];
    return policy.analyzeEdit(face, edit, mesh);
}

/**
 * Thrown by a kernel mutation path when the {@link FaceKindInvariantPolicy}
 * returns `permitted: 'reject'` and the caller chooses to surface a
 * hard error rather than a UI modal. The {@link EditAnalysis} is
 * carried as a field so the caller (or the UI) can render the
 * diagnostic without a second analysis pass.
 *
 * Phase A does NOT wire any mutation path to throw this — Phase B / C
 * are responsible for the application path. The class is exported now
 * so tooling that builds against this module can reference the type.
 * @internal
 */
export class EditRejection extends Error {
    readonly analysis: EditAnalysis;
    constructor(analysis: EditAnalysis) {
        super(/* internal */ `Edit rejected: ${analysis.userExplanation}`);
        // Preserve the error name across the class hierarchy.
        this.name = 'EditRejection';
        this.analysis = analysis;
    }
}
