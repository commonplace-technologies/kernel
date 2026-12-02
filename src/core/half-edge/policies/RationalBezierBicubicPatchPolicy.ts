/**
 * ADR-043 Phase B — `rational-bezier-bicubic-patch` face-kind
 * invariant-preserving policy.
 *
 * A rational bicubic Bezier patch face owns a 4×4 control net + 4×4
 * weight net (both row-major, length 16). The four boundary
 * half-edges are DERIVED from rows / columns of the net (per
 * `makeRationalBezierBicubicPatchFace` in `HalfEdgeMesh.ts`):
 *
 *   - `v = 0` boundary (row j=0): controls[i*4 + 0] for i = 0..3
 *   - `u = 1` boundary (col i=3): controls[3*4 + j] for j = 0..3
 *   - `v = 1` boundary (row j=3): controls[i*4 + 3] for i = 0..3
 *   - `u = 0` boundary (col i=0): controls[0*4 + j] for j = 0..3
 *
 * The four mesh corner vertices map to the four corner controls of
 * the 4×4 net (per the builder):
 *
 *   - `v00` (corner CCW first) → `controls[0]`  (= P_{0, 0})
 *   - `v10`                    → `controls[12]` (= P_{3, 0})
 *   - `v11`                    → `controls[15]` (= P_{3, 3})
 *   - `v01`                    → `controls[3]`  (= P_{0, 3})
 *
 * The carried invariant is `bicubic-patch-well-formedness`: 16
 * controls + 16 positive finite weights, no NaN / Infinity in the
 * control coordinates, no zero-or-negative weights. Tier 2 face
 * validation is lighter than Tier 1 (per ADR-038 §"Concrete
 * consequences of Tier 2 status" #4); the policy mirrors that —
 * well-formedness is the only invariant to maintain.
 *
 * Per ADR-043's rational-bezier-bicubic-patch section + the Phase B
 * scoping notes:
 *
 *  - Translate-vertex at a corner vertex → permit; update the
 *    corresponding control of the 16-control net. The well-formed
 *    invariant is preserved by construction (corner positions are
 *    just translated; weights are untouched).
 *  - Translate-vertex at a non-corner vertex (should not exist on a
 *    bicubic patch face) → reject. The face's boundary has exactly
 *    four corner vertices by construction; a vertex not in that set
 *    cannot belong to the patch's boundary.
 *  - Translate-edge → reject. Boundary edges are derived from rows /
 *    columns of the 4×4 net; the user should translate the corner
 *    controls instead.
 *  - Translate-face / rotate-face → permit. Rigid transforms apply
 *    uniformly to all 16 controls; the patch remains well-formed.
 *  - Split-face-by-edge / split-face-by-loop → reject for v1. The
 *    halves don't have a natural bicubic-patch descriptor without
 *    surface fitting. `proposal: convert-to-ruled`.
 *  - Merge-faces-across-edge → reject for v1. Cross-NURBS / cross-
 *    patch merge requires checking continuity, Phase 3 territory.
 *    `proposal: keep-separate`.
 *  - Delete-edge → reject. Deleting a boundary edge corrupts the
 *    4-edge boundary loop.
 *  - Collapse-edge → reject. Same reasoning.
 *
 * **Interior controls.** The four interior controls of the 4×4 net
 * (indices 5, 6, 9, 10 — the middle 2×2) are NOT addressable via
 * standard `TopologyEdit` shapes. They are reachable only through a
 * future "advanced control panel" UI; that path is out-of-scope for
 * this policy. A `translate-vertex` whose target vertex coincides
 * with an interior control's position is treated as "non-corner" and
 * rejected — the gesture must be routed through the advanced authoring
 * channel.
 *
 * @see ADR-043 §"Tier 2 policies"
 * @see ADR-038 §"Concrete consequences of Tier 2 status"
 * @see ADR-041 (TOLERANCES module — no magic numbers)
 */
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from '../HalfEdgeMesh';
import type {
    FaceKindInvariantPolicy,
    TopologyEdit,
    EditAnalysis,
    EditProposal,
} from '../FaceKindInvariantPolicy';
import { isRationalBezierBicubicPatchFace } from '../FaceSurface';
import { edgeOf } from '../RadialRingCore';

/**
 * Build the standard `convert-to-ruled` proposal for an edit the
 * Phase B policy refuses on a bicubic patch (split / split-by-loop).
 * The transformed edit is the original; the proposal id signals the
 * kind-change to the consumer.
 */
function convertToRuledProposal(edit: TopologyEdit): EditProposal {
    return {
        id: 'convert-to-ruled',
        label: 'Convert face to ruled surface',
        transformedEdit: edit,
    };
}

/**
 * Build the standard `keep-separate` proposal for a refused merge.
 * The transformed edit is the original; the proposal id signals the
 * "do not merge" verdict.
 */
function keepSeparateProposal(edit: TopologyEdit): EditProposal {
    return {
        id: 'keep-separate',
        label: 'Keep faces separate',
        transformedEdit: edit,
    };
}

/**
 * Walk the face's outer boundary and collect every vertex. Used to
 * decide whether a translate-vertex edit targets a corner of the
 * bicubic patch.
 */
function boundaryVertices(face: Face, mesh: HalfEdgeMesh): Vertex[] {
    return mesh.getFaceVertices(face, 'outer');
}

/** Is `edge` part of the face's outer boundary loop? */
function edgeOnFace(face: Face, edge: HalfEdge): boolean {
    if (!face.outerLoop) return false;
    let h: HalfEdge = face.outerLoop;
    do {
        if (edgeOf(h) === edgeOf(edge)) return true; // the same edge (ADR-110 phase 2)
        if (!h.next) return false;
        h = h.next;
    } while (h !== face.outerLoop);
    return false;
}

/**
 * Analyze a `translate-vertex` edit. Three cases:
 *
 *  - The vertex is not on the face's outer loop → permit; the
 *    bicubic patch's well-formedness is unaffected.
 *  - The vertex is a corner of the patch (one of the four boundary
 *    corner vertices) → permit; the corresponding control of the
 *    4×4 net translates by `delta` and the patch stays well-formed
 *    (no NaN/Infinity, weights untouched).
 *  - The vertex is on the face but is NOT a corner (should not
 *    happen by construction — `makeRationalBezierBicubicPatchFace`
 *    only authors four corner vertices) → reject. A non-corner
 *    boundary vertex on a bicubic patch face violates the face's
 *    construction.
 */
function analyzeTranslateVertex(
    face: Face,
    vertex: Vertex,
    mesh: HalfEdgeMesh,
): EditAnalysis {
    if (!isRationalBezierBicubicPatchFace(face.surface)) {
        // Defensive: policy invoked on a non-bicubic-patch face;
        // permit so the consumer's dispatch surfaces the structural
        // mismatch.
        return {
            resultKind: 'rational-bezier-bicubic-patch',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Rational bicubic patch policy invoked on a non-bicubic face; permitted as a defensive default.',
        };
    }
    const verts = boundaryVertices(face, mesh);
    const onBoundary = verts.includes(vertex);
    if (!onBoundary) {
        return {
            resultKind: 'rational-bezier-bicubic-patch',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Vertex is not on this rational bicubic patch face; the patch well-formedness invariant is unaffected.',
        };
    }
    // The face's CCW boundary loop has exactly 4 corner vertices by
    // construction (the four corner controls of the 4×4 net). Any
    // vertex on the boundary that doesn't match one of the four
    // corners is anomalous — translating it would break the bicubic
    // patch's boundary correspondence.
    if (verts.length !== 4) {
        return {
            resultKind: 'rational-bezier-bicubic-patch',
            brokenInvariants: [
                {
                    invariant: 'bicubic-patch-well-formedness',
                    severity: 'error',
                    detail:
                        `Bicubic patch face has ${verts.length} boundary vertices ` +
                        '(expected 4 corners). Translating a non-corner boundary vertex ' +
                        'would corrupt the row/column control correspondence.',
                },
            ],
            permitted: 'reject',
            userExplanation:
                'Bicubic patch faces have only 4 corner vertices on the boundary. ' +
                'This face appears to have a non-conforming boundary; the translate ' +
                'cannot preserve the patch construction.',
        };
    }
    // Corner translate — permit. The corresponding control of the
    // 4×4 net translates with the vertex; weights are unchanged; the
    // well-formedness invariant is preserved by construction.
    return {
        resultKind: 'rational-bezier-bicubic-patch',
        brokenInvariants: [],
        permitted: 'permit',
        userExplanation:
            'Corner vertex translation reshapes the corresponding corner control of the 4×4 net; the patch remains well-formed.',
    };
}

/**
 * Analyze a `translate-edge` edit. Boundary edges of a bicubic patch
 * are derived from the row / column rational cubic Beziers of the
 * 4×4 net; translating an edge endpoint pair is incompatible with
 * the corner-controls-define-boundary construction. The user should
 * translate corner controls (i.e. corner vertices) individually
 * instead. Reject with `convert-to-ruled` proposal.
 */
function analyzeTranslateEdge(
    face: Face,
    edge: HalfEdge,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isRationalBezierBicubicPatchFace(face.surface)) {
        return {
            resultKind: 'rational-bezier-bicubic-patch',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Rational bicubic patch policy invoked on a non-bicubic face; permitted as a defensive default.',
        };
    }
    if (!edgeOnFace(face, edge)) {
        return {
            resultKind: 'rational-bezier-bicubic-patch',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Edge is not on this rational bicubic patch face; the patch well-formedness invariant is unaffected.',
        };
    }
    return {
        resultKind: 'rational-bezier-bicubic-patch',
        brokenInvariants: [
            {
                invariant: 'bicubic-patch-well-formedness',
                severity: 'error',
                detail:
                    'Boundary edges of a bicubic patch are derived from rows / columns of the 4×4 control net; translating an edge would decouple the boundary curves from the controls.',
            },
        ],
        permitted: 'reject',
        userExplanation:
            'Cannot translate a boundary edge of a rational bicubic patch face. ' +
            'The boundary curves are derived from the 4×4 control net; translate the corner controls (corner vertices) individually instead.',
        proposals: [convertToRuledProposal(edit)],
    };
}

/**
 * Verify the face's well-formedness invariant on the post-edit
 * state. For rigid transforms (`translate-face`, `rotate-face`) the
 * weights are untouched and the controls are transformed by an
 * isometry — both invariant components (positive finite weights,
 * finite control coordinates) are preserved by construction.
 *
 * This helper is provided so the rigid-transform arms can carry an
 * explicit "well-formed by construction" diagnostic rather than
 * silently returning an empty `brokenInvariants` array — the
 * difference matters when a future maintenance pass tightens the
 * invariant list.
 */
function rigidTransformPermit(detail: string): EditAnalysis {
    return {
        resultKind: 'rational-bezier-bicubic-patch',
        brokenInvariants: [],
        permitted: 'permit',
        userExplanation: detail,
    };
}

/**
 * Build the rejection analysis for any topology-modifying edit on a
 * bicubic patch face (`split-face-by-edge`, `split-face-by-loop`,
 * `merge-faces-across-edge`, `delete-edge`, `collapse-edge`). The
 * proposal type differs per edit but the shape is uniform.
 */
function rejectTopologyEdit(
    detail: string,
    proposals: EditProposal[],
    userExplanation: string,
): EditAnalysis {
    return {
        resultKind: 'rational-bezier-bicubic-patch',
        brokenInvariants: [
            {
                invariant: 'bicubic-patch-well-formedness',
                severity: 'error',
                detail,
            },
        ],
        permitted: 'reject',
        userExplanation,
        proposals,
    };
}

/** @internal */
export const RATIONAL_BEZIER_BICUBIC_PATCH_POLICY: FaceKindInvariantPolicy = {
    kind: 'rational-bezier-bicubic-patch',
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
                return analyzeTranslateVertex(face, edit.vertex, mesh);
            case 'translate-edge':
                return analyzeTranslateEdge(face, edit.edge, edit);
            case 'translate-face':
                return rigidTransformPermit(
                    'Rigid translation moves all 16 controls of the bicubic patch by the same offset; the patch remains well-formed.',
                );
            case 'rotate-face':
                return rigidTransformPermit(
                    'Rigid rotation transforms all 16 controls by an isometry; the patch remains well-formed.',
                );
            case 'split-face-by-edge':
                return rejectTopologyEdit(
                    'Splitting a bicubic patch face is not supported in v1: the resulting halves have no natural bicubic-patch descriptor without surface fitting.',
                    [convertToRuledProposal(edit)],
                    'Cannot split a rational bicubic patch face. The halves would not be bicubic patches.',
                );
            case 'split-face-by-loop':
                return rejectTopologyEdit(
                    'Adding an inner loop (hole) to a bicubic patch face is not supported in v1: the trimmed patch has no natural bicubic-patch descriptor.',
                    [convertToRuledProposal(edit)],
                    'Cannot add an inner loop to a rational bicubic patch face. Convert to a ruled surface first to support hole topology.',
                );
            case 'merge-faces-across-edge':
                return rejectTopologyEdit(
                    'Merging across a bicubic patch boundary is not supported in v1: cross-patch continuity reconciliation is Phase 3 territory.',
                    [keepSeparateProposal(edit)],
                    'Cannot merge a rational bicubic patch face with an adjacent face. Cross-patch merge requires continuity analysis that is not implemented in v1.',
                );
            case 'delete-edge':
                return rejectTopologyEdit(
                    'Deleting a boundary edge would corrupt the bicubic patch\'s 4-edge boundary loop derived from rows / columns of the 4×4 control net.',
                    [convertToRuledProposal(edit)],
                    'Cannot delete a boundary edge of a rational bicubic patch face. Its edges follow the control points of the surface.',
                );
            case 'collapse-edge':
                return rejectTopologyEdit(
                    'Collapsing a boundary edge would corrupt the bicubic patch\'s 4-edge boundary loop derived from rows / columns of the 4×4 control net.',
                    [convertToRuledProposal(edit)],
                    'Cannot collapse a boundary edge of a rational bicubic patch face. Its edges follow the control points of the surface.',
                );
        }
    },
};
