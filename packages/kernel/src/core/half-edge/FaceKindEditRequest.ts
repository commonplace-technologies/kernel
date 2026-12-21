/**
 * ADR-043 Phase C — the bridge type between the kernel-side edit
 * analysis ({@link EditAnalysis}, produced by `analyzeEditOnFace`) and
 * the React confirmation modal.
 *
 * Phases A + B shipped the per-face-kind invariant *analysis* — given a
 * `(face, edit)` pair, each policy returns whether the edit would break
 * a face invariant and what the safe re-fit is. Phase C is the UI that
 * surfaces that decision to the user *before* the edit commits. This
 * module is the framework-free contract that lets the two halves talk:
 *
 *  - The interception site (the host's Move commit) builds a
 *    {@link FaceKindEditRequest} from one or more `EditAnalysis` results
 *    and a `resolve` continuation, then hands it to the store via
 *    the tool context.
 *  - The host's dialog reads the request out of the store, renders
 *    the diagnostic + choices, and calls `resolve(decision)` with the
 *    user's pick.
 *
 * Keeping the types here (next to the policy engine, with no React /
 * Zustand imports) means the gizmo never imports UI code and the modal
 * never imports the gizmo — they share only this vocabulary.
 *
 * @see ADR-043 (Phase C / "UI integration")
 * @see ./FaceKindInvariantPolicy.ts
 */

import type { FaceSurfaceKind } from './FaceSurface';
import type { EditAnalysis, EditProposal, ConstraintViolation } from './FaceKindInvariantPolicy';
import { say, sentences } from '../messages/say';

/**
 * The three ways the user can resolve a confirmation modal.
 *
 *  - `'refit'` — accept the policy's safe proposal (re-fit the face to a
 *    Tier-1 kind, e.g. ruled, or re-triangulate to keep planar). This is
 *    the DEFAULT / safe action: the kernel never silently degrades a
 *    Tier-1 face to a Tier-2 fallback, so the only automatic path is the
 *    one that *preserves* constructibility. The chosen proposal is
 *    reported back so the kernel can apply its `transformedEdit`.
 *  - `'fallback'` — proceed with the edit unchanged. The face keeps its
 *    nominal kind but the geometry no longer satisfies the invariant
 *    (it becomes a "fallback" face). This is an explicit, opt-in choice
 *    — never the default.
 *  - `'cancel'` — abandon the edit entirely. The kernel restores the
 *    exact pre-edit state; nothing lands on the undo stack.
 * @internal
 */
export type FaceKindEditDecisionKind = 'refit' | 'fallback' | 'cancel';

/**
 * The user's resolution of a {@link FaceKindEditRequest}. `'cancel'` and
 * `'fallback'` carry no payload; `'refit'` carries the id of the
 * proposal the user accepted (so the resolver can look it up in
 * {@link FaceKindEditRequest.refitProposal} and apply its
 * `transformedEdit`).
 * @internal
 */
export type FaceKindEditDecision =
    | { kind: 'cancel' }
    | { kind: 'fallback' }
    | { kind: 'refit'; proposalId: string };

/**
 * One face's slice of a (possibly multi-face) confirmation. A single
 * vertex translate can touch several faces — each shared face produces
 * its own {@link EditAnalysis}; the modal aggregates them. This is the
 * per-face row the modal renders.
 * @internal
 */
export interface FaceKindEditFaceRow {
    /** The id of the affected face (stable across the edit per ADR-006). */
    faceId: string;
    /** The face's surface kind BEFORE the edit. */
    fromKind: FaceSurfaceKind;
    /** The face's surface kind if the edit is applied unchanged (usually === fromKind). */
    toKind: FaceSurfaceKind;
    /** The invariants this edit would break on this face. */
    brokenInvariants: ConstraintViolation[];
    /** The policy's plain-language explanation for this face. */
    explanation: string;
    /** This face's verdict (`'confirm'` or `'reject'`). */
    verdict: EditAnalysis['permitted'];
}

/**
 * The full request handed to the UI. Built by the interception site from
 * the aggregated per-face analyses plus a `resolve` continuation.
 *
 * `resolve` is invoked EXACTLY ONCE with the user's decision; calling it
 * commits, degrades, or cancels the edit on the kernel side and clears
 * the modal. The modal must not mutate the kernel directly — its only
 * job is to render the request and call `resolve`.
 * @internal
 */
export interface FaceKindEditRequest {
    /** Stable id (one per surfaced modal) for keying + analytics. */
    id: string;
    /**
     * Headline summarizing what is breaking, derived from the aggregated
     * analyses (e.g. "This edit will make 1 face non-developable.").
     */
    title: string;
    /** The per-face breakdown the modal renders. */
    faces: FaceKindEditFaceRow[];
    /**
     * The single safe re-fit proposal offered as the DEFAULT action.
     * Drawn from the policies' proposals (the Tier-1-preserving option:
     * `convert-to-ruled`, `accept-as-ruled`, `auto-triangulate`, …).
     * `null` when no policy offered a proposal (e.g. a pure `reject`
     * with no safe alternative) — in that case the modal offers only
     * Cancel and (when permitted) Proceed.
     */
    refitProposal: EditProposal | null;
    /**
     * True when at least one face's verdict is `'reject'` (a hard
     * `error`-severity violation). When set, the "proceed as fallback"
     * action is DISABLED — the kernel will not apply an edit that a
     * policy hard-rejected; the only resolutions are re-fit (if a
     * proposal exists) or cancel.
     */
    hasHardReject: boolean;
    /** With `hasHardReject`, why the edit cannot be applied as is, shown in the dialog. */
    refusalReason?: string | null;
    /** Invoked once with the user's decision. */
    resolve: (decision: FaceKindEditDecision) => void;
}

const FACE_KINDS: ReadonlySet<FaceSurfaceKind> = new Set<FaceSurfaceKind>(['planar', 'ruled', 'ruled-chain', 'developable-bezier',
    'tangent-developable', 'rational-bezier-bicubic-patch', 'nurbs-surface-bicubic', 'host-patch', 'trimmed-rail', 'trimmed-patch']);

/**
 * Human-readable label for a face-surface kind, falling back to the raw
 * kind string for any future kind not yet in the catalog.
 *
 * Read when asked, not when this module evaluates: hosts import this
 * module on first paint, and text written at evaluation would bring the
 * English catalog (`sayAtLoad.ts`) with it. The dialog that shows a label
 * opens during an edit, after the edit lane has loaded the catalog.
 * @internal
 */
export function faceKindLabel(kind: FaceSurfaceKind): string {
    return FACE_KINDS.has(kind) ? sentences(say(`term.face-kind-${kind}`)) : kind;
}

/**
 * The set of proposal ids that REPAIR / re-fit the face to a Tier-1
 * (constructible) kind — i.e. the "safe" choices a policy can offer.
 * Used by {@link pickRefitProposal} to choose which proposal becomes the
 * default action and to drop any non-repairing proposal (none exist
 * today, but the allow-list keeps the default honest if a policy later
 * adds an unsafe proposal).
 */
const REFIT_PROPOSAL_IDS: ReadonlySet<string> = new Set([
    'auto-triangulate',
    'convert-to-ruled',
    'accept-as-ruled',
    'split-with-new-rulings',
    'merge-as-ruled',
    'merge-as-developable-bezier',
    'keep-separate',
]);

/**
 * Choose the single safe re-fit proposal to surface as the default
 * action, given the proposals from one or more per-face analyses.
 *
 * Policies may offer several proposals (e.g. planar out-of-plane offers
 * both `auto-triangulate` and `convert-to-ruled`). We prefer, in order:
 *
 *  1. `auto-triangulate` — keeps the face's CURRENT kind (planar) and is
 *     the least surprising "keep it constructible" repair.
 *  2. `convert-to-ruled` / `accept-as-ruled` — re-tag to a Tier-1
 *     ruled/developable kind.
 *  3. Any other repairing proposal in {@link REFIT_PROPOSAL_IDS}.
 *
 * `options.exclude` drops proposal ids before ranking. The Move gesture
 * excludes `auto-triangulate`: by the decision of 2026-09-30
 * (ADR-100, a bent face re-solves its neighbors) a bend is never
 * answered by triangulation.
 *
 * Returns `null` when no repairing proposal is present.
 * @internal
 */
export function pickRefitProposal(
    proposals: readonly EditProposal[],
    options: { exclude?: readonly string[] } = {},
): EditProposal | null {
    const repairing = proposals.filter(
        (p) => REFIT_PROPOSAL_IDS.has(p.id) && !options.exclude?.includes(p.id),
    );
    if (repairing.length === 0) return null;
    const priority = ['auto-triangulate', 'convert-to-ruled', 'accept-as-ruled'];
    for (const id of priority) {
        const hit = repairing.find((p) => p.id === id);
        if (hit) return hit;
    }
    return repairing[0];
}
