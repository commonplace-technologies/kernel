/**
 * ADR-043 Phase C — aggregate the per-face invariant analysis for a
 * direct-manipulation *vertex translate* gesture.
 *
 * This is the kernel-side half of the confirmation flow: given the
 * PRE-edit mesh, the set of vertices a Move gesture is about to displace,
 * and the (local-space) delta, it runs `analyzeEditOnFace` for every
 * (affected face × moved vertex) pair and folds the results into a single
 * verdict + the data the modal needs.
 *
 * It is intentionally a pure function over a read-only view of the mesh
 * (it never mutates) so it can be:
 *  - called by the host's commit move against the restored
 *    pre-edit state, and
 *  - unit-tested directly against any `HalfEdgeMesh` fixture.
 *
 * A face whose EVERY vertex takes the translate is moved whole: the Move
 * carries its curves and any surface it holds by value with it
 * (`CarryTransform`), so it keeps its kind and is not examined. Except a
 * face that lies on another face's surface (a `host-patch`, or one bounded
 * by a `surface-trim`): moved without its host, it leaves that surface.
 *
 * Out of scope (per ADR-043 "What's explicitly OUT of scope"): cross-face
 * constraint propagation beyond aggregation, and edits other than vertex
 * translates. Translate-face / rotate-face are rigid and every policy
 * `permit`s them, so they never produce a modal; this helper covers the
 * one gesture that genuinely breaks invariants — pushing a corner vertex
 * off its face's surface.
 *
 * @see ./FaceKindInvariantPolicy.ts
 * @see ./FaceKindEditRequest.ts
 */

import type { Vector3 } from '../math/linear';
import type { Face, Vertex, HalfEdgeMesh } from './HalfEdgeMesh';
import { analyzeEditOnFace, type EditAnalysis, type EditProposal, type Invariant } from './FaceKindInvariantPolicy';
import { analyzeRuledDevelopability } from './policies/RuledPolicy';
import { isRuledSurface } from './FaceSurface';
import type { FaceKindEditFaceRow } from './FaceKindEditRequest';
import { pickRefitProposal, faceKindLabel } from './FaceKindEditRequest';

/**
 * The aggregate outcome of analyzing a vertex-move gesture across every
 * face it touches. Returned only when at least one face wants a
 * confirmation or rejection — a fully-`permit` gesture returns `null`
 * (no modal, no spam).
 * @internal
 */
export interface VertexMoveInvariantOutcome {
    /** Per-face rows for the faces that flagged a `confirm`/`reject`. */
    faces: FaceKindEditFaceRow[];
    /** The single safe re-fit proposal to offer as the default action (or null). */
    refitProposal: EditProposal | null;
    /**
     * True when any face's verdict is a hard `reject`, or the edit would
     * bend a `planar` face off its plane (validator rule 24 refuses that
     * result, so applying the edit as is is not offered).
     */
    hasHardReject: boolean;
    /** Why the edit cannot be applied as is, in the person's terms; `null` when it can. */
    refusalReason: string | null;
    /** Headline summarizing what is breaking. */
    title: string;
}

/**
 * The reason a Move that bends a flat face is refused: rule 24 (on by
 * default since 2026-11-24) refuses a `planar` face off its plane.
 * @internal
 */
export const BENT_FLAT_FACE_REASON =
    'Moving this would bend a flat face out of its plane, and bending a flat face this way is not supported yet.';

/**
 * Enumerate the faces whose OUTER loop contains `vertexId`. Scans the
 * face table (modest size; this runs once per gesture commit, not per
 * frame). Robust against the threaded-slit traversal quirks because it
 * delegates to `getFaceVertices(face, 'outer')`, the same simple-boundary
 * view the policies use.
 */
function facesIncidentToVertex(mesh: HalfEdgeMesh, vertexId: string): Face[] {
    const out: Face[] = [];
    for (const face of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(face, 'outer');
        if (verts.some((v) => v.id === vertexId)) out.push(face);
    }
    return out;
}

/** Severity ranking so we can fold many verdicts into the worst one. */
function verdictRank(p: EditAnalysis['permitted']): number {
    switch (p) {
        case 'reject': return 2;
        case 'confirm': return 1;
        case 'permit': return 0;
    }
}

/**
 * Compose the modal headline from the affected-face rows. Singular when
 * one face; names the target kind when every affected face shares one.
 */
function composeTitle(rows: FaceKindEditFaceRow[]): string {
    const n = rows.length;
    const noun = n === 1 ? 'face' : 'faces';
    // When every affected face is the same kind, name it for a sharper
    // message ("…make 1 ruled surface non-developable" reads worse than
    // a kind-agnostic line, so we phrase around the broken invariant).
    const kinds = new Set(rows.map((r) => r.fromKind));
    if (kinds.size === 1) {
        const label = faceKindLabel([...kinds][0]);
        return `This edit will break the ${label} invariant on ${n} ${noun}.`;
    }
    return `This edit will break a surface invariant on ${n} ${noun}.`;
}

/**
 * Options for {@link analyzeVertexMoveInvariants}.
 * @internal
 */
export interface VertexMoveInvariantOptions {
    /**
     * Faces this gate should not examine. ADR-100 (bend) D6: on a Move, a
     * flat face is answered by the bend re-solve (or its typed refusal)
     * before this gate runs, so the gizmo skips every planar-class face
     * and the confirmation is kept for genuinely curved faces.
     */
    skipFace?: (face: Face) => boolean;
    /**
     * The mesh the whole gesture makes, built on a copy by the caller that
     * carries the Move out (`verbs/predictVertexTranslate`, with
     * the gesture's arc rule). Called at most once, and only if a policy
     * judges a face after the edit (the `ruled` developability guard).
     * Omitted, those policies judge the edit as before the guard.
     */
    after?: () => HalfEdgeMesh | null;
    /**
     * Invariants the caller has accepted breaking: a face whose only
     * objection is a `confirm` on these is not reported. The Move verb's
     * `twistCurved` passes `['ruled-developable']`.
     */
    accept?: readonly Invariant[];
}

/** Is `analysis` only a `confirm` on invariants the caller accepted? */
function accepted(analysis: EditAnalysis, accept: readonly Invariant[] | undefined): boolean {
    return !!accept && analysis.permitted === 'confirm' && analysis.brokenInvariants.length > 0
        && analysis.brokenInvariants.every((b) => accept.includes(b.invariant));
}

/**
 * Analyze a vertex-translate gesture against every face it touches.
 *
 * @param mesh       The mesh in its PRE-edit state (positions unchanged).
 * @param vertexIds  The ids of the vertices the gesture will displace.
 * @param delta      The local-space translation applied to each vertex.
 * @param options    See {@link VertexMoveInvariantOptions}.
 * @returns The aggregate outcome, or `null` when every affected face
 *          permits the edit (no confirmation needed).
 * @internal
 */
export function analyzeVertexMoveInvariants(
    mesh: HalfEdgeMesh,
    vertexIds: Iterable<string>,
    delta: Vector3,
    options: VertexMoveInvariantOptions = {},
): VertexMoveInvariantOutcome | null {
    // De-dup (face, vertex) pairs: a face is examined once per distinct
    // moved vertex it owns, and we keep only the WORST analysis per face
    // so a face that both permits (via one vertex) and confirms (via
    // another) is reported as confirm.
    const worstByFace = new Map<string, { face: Face; analysis: EditAnalysis }>();
    const moved = new Set(vertexIds);
    const wholeness = new Map<string, boolean>();
    const movesWhole = (face: Face): boolean => {
        let whole = wholeness.get(face.id);
        if (whole === undefined) {
            const loop = mesh.getFaceHalfEdges(face, 'all');
            whole = face.surface.kind !== 'host-patch'
                && loop.every((he) => moved.has(he.vertex.id) && he.curve.type !== 'surface-trim');
            wholeness.set(face.id, whole);
        }
        return whole;
    };

    // The mesh the whole gesture makes, built once and only if a policy
    // asks (the `ruled` developability guard): every moved vertex at once,
    // so moving a cylinder's whole top rim reads as the oblique cylinder
    // it makes, not as one twisted corner after another.
    let predicted: HalfEdgeMesh | null | undefined;
    const build = options.after;
    const after = build
        ? (): HalfEdgeMesh | null => (predicted !== undefined ? predicted : (predicted = build()))
        : undefined;

    for (const vId of moved) {
        const vertex: Vertex | undefined = mesh.vertices.get(vId);
        if (!vertex) continue;
        for (const face of facesIncidentToVertex(mesh, vId)) {
            if (options.skipFace?.(face)) continue;
            if (movesWhole(face)) continue;
            const analysis = analyzeEditOnFace(
                face,
                { kind: 'translate-vertex', vertex, delta, after },
                mesh,
            );
            if (analysis.permitted === 'permit' || accepted(analysis, options.accept)) continue;
            const prior = worstByFace.get(face.id);
            if (!prior || verdictRank(analysis.permitted) > verdictRank(prior.analysis.permitted)) {
                worstByFace.set(face.id, { face, analysis });
            }
        }
    }

    return foldOutcome([...worstByFace.values()]);
}

/** The aggregate outcome of per-face analyses that each object (`confirm` / `reject`). */
function foldOutcome(objections: { face: Face; analysis: EditAnalysis }[]): VertexMoveInvariantOutcome | null {
    if (objections.length === 0) return null;

    const rows: FaceKindEditFaceRow[] = [];
    const allProposals: EditProposal[] = [];
    let hasHardReject = false;
    let refusalReason: string | null = null;

    for (const { face, analysis } of objections) {
        if (analysis.permitted === 'reject') {
            hasHardReject = true;
            refusalReason ??= analysis.userExplanation;
        } else if (analysis.resultKind === 'planar' && analysis.brokenInvariants.some((v) => v.invariant === 'planarity')) {
            // Applied as is, the face stays `planar` off its plane, which
            // the validator refuses: no "keep as fallback" for it.
            hasHardReject = true;
            refusalReason ??= BENT_FLAT_FACE_REASON;
        }
        if (analysis.proposals) allProposals.push(...analysis.proposals);
        rows.push({
            faceId: face.id,
            fromKind: face.surface.kind,
            toKind: analysis.resultKind,
            brokenInvariants: analysis.brokenInvariants,
            explanation: analysis.userExplanation,
            verdict: analysis.permitted,
        });
    }

    return {
        faces: rows,
        // ADR-100 (bend) D6 — triangulating a bent face is rejected by
        // ruling, so it is never the re-fit a Move offers.
        refitProposal: pickRefitProposal(allProposals, { exclude: ['auto-triangulate'] }),
        hasHardReject,
        refusalReason,
        title: composeTitle(rows),
    };
}

/**
 * The gate for an edit that places vertices by a map (a Rotate, Scale or
 * Mirror): not one translate, so the per-kind policies' `translate-vertex`
 * analysis does not apply. Checked: the `ruled` developability guard
 * (`analyzeRuledDevelopability`) on every `ruled` face with a corner among
 * `vertexIds`, against `after`, the mesh the whole edit makes (built on a
 * copy by the caller that carries it out, called at most once). A face
 * moved whole by an affine map stays developable and reads so in `after`.
 *
 * @param mesh      The mesh in its PRE-edit state.
 * @param vertexIds The ids of the vertices the edit places.
 * @param after     The mesh the edit makes.
 * @returns The aggregate outcome, or `null` when nothing objects.
 * @internal
 */
export function analyzePlacementInvariants(
    mesh: HalfEdgeMesh,
    vertexIds: Iterable<string>,
    after: () => HalfEdgeMesh | null,
): VertexMoveInvariantOutcome | null {
    let predicted: HalfEdgeMesh | null | undefined;
    const once = (): HalfEdgeMesh | null => (predicted !== undefined ? predicted : (predicted = after()));
    const seen = new Set<string>();
    const objections: { face: Face; analysis: EditAnalysis }[] = [];
    for (const vId of new Set(vertexIds)) {
        for (const face of facesIncidentToVertex(mesh, vId)) {
            if (seen.has(face.id)) continue;
            seen.add(face.id);
            if (!isRuledSurface(face.surface)) continue;
            const analysis = analyzeRuledDevelopability(face, mesh, once);
            if (analysis) objections.push({ face, analysis });
        }
    }
    return foldOutcome(objections);
}
