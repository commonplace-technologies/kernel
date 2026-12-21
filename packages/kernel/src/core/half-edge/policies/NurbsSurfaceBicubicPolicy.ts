/**
 * ADR-043 Phase B — `nurbs-surface-bicubic` face-kind invariant-
 * preserving policy.
 *
 * A NURBS surface face owns the entire `(countU × countV)` control
 * net + matching weight net + clamped knot vectors `knotsU` /
 * `knotsV` as the geometric source of truth. The boundary loop is
 * derived as rational cubic Bezier sub-edges (one per distinct
 * internal knot interval per side), authored by
 * `makeNurbsSurfaceBicubicFace` in `HalfEdgeMesh.ts`.
 *
 * For a 4×4 NURBS with no internal knots (the common Bezier-as-
 * NURBS case) the boundary is a single rational cubic Bezier on
 * each of its four sides — total 4 half-edges, 4 corner vertices.
 * For larger NURBS or surfaces with internal knots, the boundary
 * has additional half-edges and additional NON-corner boundary
 * vertices at the seams between sub-pieces.
 *
 * Per ADR-043's nurbs-surface-bicubic section + the Phase B scoping
 * notes:
 *
 *  - Translate-vertex at a corner vertex (one of the four corners
 *    of the patch's boundary loop) → permit; the corresponding
 *    corner control of the net translates with the vertex.
 *  - Translate-vertex at a non-corner boundary vertex (only present
 *    when the NURBS has internal knots on the relevant side) →
 *    permit; the boundary controls of the net along the same edge
 *    re-fit to track the translated vertex.
 *  - Translate-vertex at a vertex not on this face's boundary →
 *    permit (the NURBS-well-formedness invariant is unaffected).
 *  - Translate-edge → reject. Boundary edges are derived; translate
 *    corner vertices individually.
 *  - Translate-face / rotate-face → permit. Rigid transforms apply
 *    uniformly to all controls; the NURBS surface remains well-
 *    formed (positive weights, clamped knots untouched, finite
 *    control coordinates preserved under isometry).
 *  - Split-face-by-edge → reject for v1. NURBS splitting via knot
 *    insertion produces two valid surfaces, but the resulting
 *    halves' identity ("which one IS the original?") is ambiguous.
 *    `proposal: convert-to-ruled` for each half.
 *  - Split-face-by-loop → reject for v1. Inner-loop trim on a NURBS
 *    surface is not in the admission scope.
 *  - Merge-faces-across-edge → reject for v1. Cross-NURBS merge
 *    requires continuity-preserving knot reconciliation (Phase 3b+
 *    territory). `proposal: keep-separate`.
 *  - Delete-edge → reject. Deleting a boundary edge corrupts the
 *    boundary loop.
 *  - Collapse-edge → reject. Same reasoning.
 *
 * Tier 2 face validation is lighter than Tier 1 (per ADR-038
 * §"Concrete consequences of Tier 2 status" #4); the policy mirrors
 * that — well-formedness is the only invariant to maintain.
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
import { isNurbsSurfaceBicubicFace } from '../FaceSurface';
import type { NurbsSurfaceBicubicFaceSurface } from '../FaceSurface';
import { copyMatchTolerance, scaleFor, magnitudeFor } from '../../math/ScaleRelativeTolerance';
import { edgeOf } from '../RadialRingCore';
import { say, sentences } from '../../messages/say';

/**
 * Build the standard `convert-to-ruled` proposal for an edit the
 * Phase B policy refuses on a NURBS surface (split, split-by-loop,
 * delete-edge, collapse-edge). The transformed edit is the original;
 * the proposal id signals the kind-change to the consumer.
 */
function convertToRuledProposal(edit: TopologyEdit): EditProposal {
    return {
        id: 'convert-to-ruled',
        label: sentences(say('face-kind.choice-ruled')),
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
 * distinguish "boundary" vertex translates (permitted) from
 * "off-face" translates (also permitted — no invariant impact) from
 * a hypothetical "interior" vertex (which doesn't exist on a v1
 * NURBS surface face).
 */
function boundaryVertices(face: Face, mesh: HalfEdgeMesh): Vertex[] {
    return mesh.getFaceVertices(face, 'outer');
}

/**
 * Is `vertex` one of the four corner vertices of the NURBS face?
 *
 * For a NURBS-as-Bezier 4×4 surface, the four corner vertices map
 * directly to the four corner controls (`P_{0,0}`, `P_{countU-1, 0}`,
 * `P_{0, countV-1}`, `P_{countU-1, countV-1}`). The boundary loop
 * walks them in CCW order: v00 → v10 → v11 → v01 → v00.
 *
 * Corner vertices live at indices `[0, countU-1, 0, countV-1]` of
 * the boundary-loop traversal — but the loop length depends on the
 * number of internal knots in each direction. The robust check is
 * "is `vertex.position` within {@link copyMatchTolerance} of the net's
 * extent (ADR-083 Wave 2; 1e-12 at unit extent) of one
 * of the four corner control positions?" The corner-control
 * positions are exact NURBS surface samples at the four corner
 * parameter values (`u ∈ {0, 1}`, `v ∈ {0, 1}`), and corner vertices
 * are authored at those positions by the builder.
 *
 * The caller is responsible for confirming the vertex is on the
 * face's boundary loop before calling this (a non-boundary vertex
 * that happens to coincide with a corner control position by
 * accident is not a real corner of THIS face).
 */
function vertexIsCorner(
    vertex: Vertex,
    surface: NurbsSurfaceBicubicFaceSurface,
): boolean {
    const s = surface.surface;
    const countU = s.uCount;
    const countV = s.vCount;
    const cornerIdx = [
        0 * countV + 0,                       // P_{0, 0}
        (countU - 1) * countV + 0,            // P_{countU-1, 0}
        0 * countV + (countV - 1),            // P_{0, countV-1}
        (countU - 1) * countV + (countV - 1), // P_{countU-1, countV-1}
    ];
    const tol = copyMatchTolerance(scaleFor(s.controls), magnitudeFor(s.controls));
    for (const idx of cornerIdx) {
        const cpos = s.controls[idx];
        if (cpos && vertex.position.distanceTo(cpos) <= tol) {
            return true;
        }
    }
    return false;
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
 * Analyze a `translate-vertex` edit on a NURBS surface face. Three
 * cases:
 *
 *  - The vertex is not on the face's boundary → permit (the NURBS
 *    well-formedness invariant is unaffected by a translate of a
 *    vertex that doesn't touch the face's geometry).
 *  - The vertex is a corner vertex → permit. The corresponding
 *    corner control of the net translates with the vertex; the
 *    NURBS surface remains well-formed (positive weights untouched,
 *    clamped knot vectors untouched, finite control coordinates
 *    preserved).
 *  - The vertex is a non-corner boundary vertex → permit. Such
 *    vertices arise on NURBS surfaces with internal knots — the
 *    boundary is a poly-Bezier and the seams between sub-pieces
 *    are mesh vertices. Translating one of these maps to a
 *    boundary-control update along the same edge of the net (the
 *    actual control-net update is the application path's
 *    responsibility, Phase C; the policy only certifies "this is
 *    legal").
 *
 * Genuinely-interior vertices (vertices not on the boundary of
 * this face that nonetheless somehow share the face's surface
 * descriptor) are not produced by the v1 NURBS builder — Phase 3a
 * of ADR-035 explicitly leaves interior trim and inner-loop
 * authoring out of scope. If the policy is invoked on such a
 * configuration, the "not on this face" path returns permit because
 * the NURBS well-formedness is unaffected by a free-floating
 * vertex.
 */
function analyzeTranslateVertex(
    face: Face,
    vertex: Vertex,
    mesh: HalfEdgeMesh,
): EditAnalysis {
    if (!isNurbsSurfaceBicubicFace(face.surface)) {
        return {
            resultKind: 'nurbs-surface-bicubic',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'NURBS surface policy invoked on a non-NURBS face; permitted as a defensive default.',
        };
    }
    const verts = boundaryVertices(face, mesh);
    const onBoundary = verts.includes(vertex);
    if (!onBoundary) {
        return {
            resultKind: 'nurbs-surface-bicubic',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Vertex is not on this NURBS surface face; the surface well-formedness invariant is unaffected.',
        };
    }
    if (vertexIsCorner(vertex, face.surface)) {
        return {
            resultKind: 'nurbs-surface-bicubic',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Corner vertex translation reshapes the corresponding corner control of the NURBS net; the surface remains well-formed.',
        };
    }
    // Non-corner boundary vertex. Present when the NURBS surface has
    // internal knots on the relevant boundary side — the boundary is a
    // poly-Bezier and inter-piece seams are mesh vertices that map to
    // boundary controls along the same edge of the net.
    return {
        resultKind: 'nurbs-surface-bicubic',
        brokenInvariants: [],
        permitted: 'permit',
        userExplanation:
            'Non-corner boundary vertex translation reshapes the corresponding boundary control of the NURBS net along the same edge; the surface remains well-formed.',
    };
}

/**
 * Analyze a `translate-edge` edit. Boundary edges of a NURBS surface
 * are derived from the row / column rational cubic Bezier sub-edges
 * of the decomposed NURBS net; translating an edge endpoint pair is
 * incompatible with the control-net-defines-boundary construction.
 * The user should translate boundary vertices individually instead.
 * Reject with `convert-to-ruled` proposal.
 */
function analyzeTranslateEdge(
    face: Face,
    edge: HalfEdge,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isNurbsSurfaceBicubicFace(face.surface)) {
        return {
            resultKind: 'nurbs-surface-bicubic',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'NURBS surface policy invoked on a non-NURBS face; permitted as a defensive default.',
        };
    }
    if (!edgeOnFace(face, edge)) {
        return {
            resultKind: 'nurbs-surface-bicubic',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Edge is not on this NURBS surface face; the surface well-formedness invariant is unaffected.',
        };
    }
    return {
        resultKind: 'nurbs-surface-bicubic',
        brokenInvariants: [
            {
                invariant: 'nurbs-surface-well-formedness',
                severity: 'error',
                detail:
                    'Boundary edges of a NURBS surface are derived from rows / columns of the NURBS control net; translating an edge would decouple the boundary curves from the controls.',
            },
        ],
        permitted: 'reject',
        userExplanation:
            'Cannot translate a boundary edge of a NURBS surface face. ' +
            'The boundary curves are derived from the control net; translate the corner vertices individually instead.',
        proposals: [convertToRuledProposal(edit)],
    };
}

/**
 * Permit-arm for rigid transforms. The full NURBS surface
 * (controls, weights, knots) is preserved under isometry: all
 * controls translate / rotate together; weights and knots are
 * scalars and untouched.
 */
function rigidTransformPermit(detail: string): EditAnalysis {
    return {
        resultKind: 'nurbs-surface-bicubic',
        brokenInvariants: [],
        permitted: 'permit',
        userExplanation: detail,
    };
}

/**
 * Build the rejection analysis for any topology-modifying edit on a
 * NURBS surface face (`split-face-by-edge`, `split-face-by-loop`,
 * `merge-faces-across-edge`, `delete-edge`, `collapse-edge`). The
 * proposal type differs per edit but the shape is uniform.
 */
function rejectTopologyEdit(
    detail: string,
    proposals: EditProposal[],
    userExplanation: string,
): EditAnalysis {
    return {
        resultKind: 'nurbs-surface-bicubic',
        brokenInvariants: [
            {
                invariant: 'nurbs-surface-well-formedness',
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
export const NURBS_SURFACE_BICUBIC_POLICY: FaceKindInvariantPolicy = {
    kind: 'nurbs-surface-bicubic',
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
                return analyzeTranslateVertex(face, edit.vertex, mesh);
            case 'translate-edge':
                return analyzeTranslateEdge(face, edit.edge, edit);
            case 'translate-face':
                return rigidTransformPermit(
                    'Rigid translation moves all NURBS controls by the same offset; the surface remains well-formed.',
                );
            case 'rotate-face':
                return rigidTransformPermit(
                    'Rigid rotation transforms all NURBS controls by an isometry; the surface remains well-formed (knots and weights untouched).',
                );
            case 'split-face-by-edge':
                return rejectTopologyEdit(
                    'Splitting a NURBS surface via knot insertion produces two valid surfaces, but the resulting halves\' identity (which IS the original) is ambiguous in v1.',
                    [convertToRuledProposal(edit)],
                    'A NURBS surface face cannot be split yet.',
                );
            case 'split-face-by-loop':
                return rejectTopologyEdit(
                    'Adding an inner loop (hole) to a NURBS surface face is not in the v1 admission scope.',
                    [convertToRuledProposal(edit)],
                    'Cannot add an inner loop to a NURBS surface face. Convert to a ruled surface first to support hole topology.',
                );
            case 'merge-faces-across-edge':
                return rejectTopologyEdit(
                    'Merging across a NURBS surface boundary requires continuity-preserving knot reconciliation, which is Phase 3b+ territory.',
                    [keepSeparateProposal(edit)],
                    'Cannot merge a NURBS surface face with an adjacent face. Cross-NURBS merge requires continuity-preserving knot reconciliation that is not implemented in v1.',
                );
            case 'delete-edge':
                return rejectTopologyEdit(
                    'Deleting a boundary edge would corrupt the NURBS surface\'s boundary loop derived from the control net.',
                    [convertToRuledProposal(edit)],
                    'Cannot delete a boundary edge of a NURBS surface face. Its edges follow the control points of the surface.',
                );
            case 'collapse-edge':
                return rejectTopologyEdit(
                    'Collapsing a boundary edge would corrupt the NURBS surface\'s boundary loop derived from the control net.',
                    [convertToRuledProposal(edit)],
                    'Cannot collapse a boundary edge of a NURBS surface face. Its edges follow the control points of the surface.',
                );
        }
    },
};
