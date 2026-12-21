/**
 * ADR-043 Phase A — `tangent-developable` face-kind invariant-
 * preserving policy.
 *
 * A tangent-developable face is the envelope of the tangent lines of
 * a 3D directrix curve:
 *
 *   S(t, s) = c(t) + s · c'(t),    t ∈ [0, 1], s ∈ [s_min, s_max]
 *
 * The face's surface descriptor carries the directrix curve and the
 * ruling parameter range `sRange`. The boundary half-edges are
 * DERIVED from the directrix (corner positions are `S(t_i, s_j)` for
 * `t_i ∈ {0, 1}`, `s_j ∈ {s_min, s_max}`) — they are NOT independent
 * geometric entities the user can move freely.
 *
 * The face carries one invariant:
 *
 *  - `tangent-developable-construction` — the directrix `c(t)` has
 *    non-zero `c'(t)` everywhere (no cusp / zero-speed sample). This
 *    is the only condition under which `S(t, s)` is a well-defined
 *    surface; if `c'` vanishes in any span, the ruling at that `t`
 *    collapses and the surface degenerates.
 *
 * Per ADR-043's tangent-developable section:
 *
 *  - Directrix control-point edit → check `c'(t) ≠ 0` post-edit. If
 *    a zero-speed sample emerges → `reject`. Otherwise → permit (the
 *    tangent-developable invariant is preserved by construction).
 *  - Boundary edge vertex translation → boundary vertices ARE corner
 *    samples `S(t_i, s_j)`; translating them is incompatible with the
 *    surface-from-directrix construction. `reject` with proposal
 *    `convert-to-ruled`.
 *  - Split → `reject` for v1; tangent-developable splits are not
 *    well-defined (the directrix can't be split unambiguously into
 *    matching halves). Proposal `convert-both-halves-to-ruled`.
 *  - Translate-face / rotate-face → permit (rigid transform of a
 *    tangent-developable surface stays tangent-developable; the
 *    directrix transforms with the surface).
 *  - Delete-edge of a boundary line ruling → would break the boundary
 *    loop's correspondence to the surface's `(t, s)` rectangle.
 *    `reject`.
 *  - Collapse-edge → likewise `reject`.
 *  - Split-by-loop → reject (inner loop on a tangent-developable face
 *    is not in the v1 admission scope).
 */
import { Vector3 } from '../../math/linear';
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from '../HalfEdgeMesh';
import type {
    FaceKindInvariantPolicy,
    TopologyEdit,
    EditAnalysis,
} from '../FaceKindInvariantPolicy';
import { isTangentDevelopable } from '../FaceSurface';
import type { TangentDevelopableFaceSurface } from '../FaceSurface';
import { pointOnTangentDevelopable } from '../../math/TangentDevelopableMath';
import { TOLERANCES } from '../../math/KernelTolerances';
import { copyMatchTolerance, degenerateDistanceFloor, scaleFor, magnitudeFor } from '../../math/ScaleRelativeTolerance';
import { facesAroundEdge } from '../RadialRingCore';

/**
 * Number of `t` samples used to verify `c'(t) ≠ 0` after a directrix
 * control-point edit. Equal-spaced on `[0, 1]`. A coarse sweep
 * suffices because a zero-speed crossing on a cubic / rational /
 * NURBS curve produces a continuous-magnitude trough — sampling at
 * 13 points across `[0, 1]` catches it unless the trough is
 * pathologically narrow.
 */
const DIRECTRIX_SAMPLE_COUNT = 13;

/**
 * Build the standard `convert-to-ruled` proposal for a
 * tangent-developable face whose construction would break under the
 * edit. The transformed edit is the original edit; the proposal id
 * signals the kind change to the consumer.
 */
function convertToRuledProposal(edit: TopologyEdit): { id: string; label: string; transformedEdit: TopologyEdit } {
    return {
        id: 'convert-to-ruled',
        label: 'Convert face to ruled surface',
        transformedEdit: edit,
    };
}

/**
 * Build the standard `convert-both-halves-to-ruled` proposal for a
 * tangent-developable face split.
 */
function convertBothHalvesToRuledProposal(
    edit: TopologyEdit,
): { id: string; label: string; transformedEdit: TopologyEdit } {
    return {
        id: 'convert-both-halves-to-ruled',
        label: 'Convert both halves to ruled surfaces',
        transformedEdit: edit,
    };
}

/**
 * Walk the face's outer boundary and collect every vertex. Used to
 * decide whether a translate-vertex edit targets a boundary corner
 * (the construction-incompatible case).
 */
function boundaryVertices(face: Face, mesh: HalfEdgeMesh): Vertex[] {
    return mesh.getFaceVertices(face, 'outer');
}

/**
 * Sample the directrix's tangent magnitude `|c'(t)|` at
 * {@link DIRECTRIX_SAMPLE_COUNT} equally-spaced points on `[0, 1]`
 * and return the minimum.
 *
 * We re-use `rulingAt`, which internally calls
 * `directrixTangentUnnormalized`. The `direction` field is `c'(t)`
 * normalized when `|c'(t)| ≥ TOLERANCES.zeroVectorLength` and the
 * zero vector otherwise — but we want the MAGNITUDE before
 * normalization, so we re-derive it via `pointOnTangentDevelopable`
 * difference. Simpler: re-use the public surface evaluation at
 * `(t, 0)` (which is `c(t)`) and at `(t, 1)` (which is `c(t) + c'(t)`).
 * The difference gives `|c'(t)|` exactly without exposing internals.
 */
function minDirectrixTangentMagnitude(surface: TangentDevelopableFaceSurface): number {
    let min = Infinity;
    for (let i = 0; i < DIRECTRIX_SAMPLE_COUNT; i++) {
        const t = i / (DIRECTRIX_SAMPLE_COUNT - 1);
        // `S(t, 0) = c(t)`, `S(t, 1) = c(t) + c'(t)`. Their difference
        // is `c'(t)` exactly.
        const surfaceForMath = { type: 'tangent-developable' as const, directrix: surface.directrix, sRange: surface.rulingRange };
        const at0 = pointOnTangentDevelopable(surfaceForMath, t, 0);
        const at1 = pointOnTangentDevelopable(surfaceForMath, t, 1);
        const mag = new Vector3().subVectors(at1, at0).length();
        if (mag < min) min = mag;
    }
    return min;
}

/**
 * Compute the directrix's tangent magnitude AFTER hypothetically
 * translating any control coinciding with `originalPos` by `delta`.
 *
 * The directrix is one of three shapes (cubic Bezier, rational cubic
 * Bezier, cubic NURBS). For each shape, the "translate any control at
 * `originalPos`" rule applies uniformly. We build a deep-copied
 * directrix with the translate applied and re-sample.
 */
function minDirectrixTangentAfterControlTranslate(
    surface: TangentDevelopableFaceSurface,
    originalPos: Vector3,
    delta: Vector3,
): number {
    const dir = surface.directrix;
    // ADR-083 Wave 2: an exact-copy match relative to the directrix's
    // extent, 1e-12 at unit extent as `zeroVectorLength` was.
    const tol = copyMatchTolerance(scaleFor(dir.controls), magnitudeFor(dir.controls));
    if ('type' in dir && dir.type === 'bezier-cubic') {
        const newControls: [Vector3, Vector3, Vector3, Vector3] = [
            dir.controls[0].clone(),
            dir.controls[1].clone(),
            dir.controls[2].clone(),
            dir.controls[3].clone(),
        ];
        for (let i = 0; i < 4; i++) {
            if (newControls[i].distanceTo(originalPos) <= tol) {
                newControls[i].add(delta);
            }
        }
        return minDirectrixTangentMagnitude({
            kind: 'tangent-developable',
            directrix: { type: 'bezier-cubic', controls: newControls },
            rulingRange: surface.rulingRange,
        });
    }
    if ('type' in dir && dir.type === 'rational-bezier-cubic') {
        const newControls: [Vector3, Vector3, Vector3, Vector3] = [
            dir.controls[0].clone(),
            dir.controls[1].clone(),
            dir.controls[2].clone(),
            dir.controls[3].clone(),
        ];
        for (let i = 0; i < 4; i++) {
            if (newControls[i].distanceTo(originalPos) <= tol) {
                newControls[i].add(delta);
            }
        }
        return minDirectrixTangentMagnitude({
            kind: 'tangent-developable',
            directrix: {
                type: 'rational-bezier-cubic',
                controls: newControls,
                weights: [dir.weights[0], dir.weights[1], dir.weights[2], dir.weights[3]],
            },
            rulingRange: surface.rulingRange,
        });
    }
    // NURBS cubic. `directrix.controls` is variable-length; clone each.
    const newControls = dir.controls.map((c) => {
        const out = c.clone();
        if (out.distanceTo(originalPos) <= tol) out.add(delta);
        return out;
    });
    return minDirectrixTangentMagnitude({
        kind: 'tangent-developable',
        directrix: {
            degree: 3,
            controls: newControls,
            weights: [...dir.weights],
            knots: [...dir.knots],
        },
        rulingRange: surface.rulingRange,
    });
}

/**
 * Does any of the directrix's controls coincide with `vertex.position`?
 * Used to decide whether a translate-vertex edit hits the directrix
 * (the construction-compatible case) vs. a corner sample boundary
 * vertex (the construction-incompatible case).
 *
 * In well-formed tangent-developable faces, the directrix controls
 * are NOT mesh vertices — the directrix lives on the surface
 * descriptor, off the half-edge boundary. But a user gesture (e.g.
 * dragging a directrix control via a future authoring tool) is
 * normalized by the tool layer into a `translate-vertex` edit
 * targeting a synthetic vertex at the control's position. The
 * position-match handles both cases uniformly.
 */
function vertexCoincidentWithDirectrixControl(
    surface: TangentDevelopableFaceSurface,
    vertex: Vertex,
): boolean {
    const controls =
        'type' in surface.directrix && surface.directrix.type === 'bezier-cubic'
            ? surface.directrix.controls
            : 'type' in surface.directrix && surface.directrix.type === 'rational-bezier-cubic'
                ? surface.directrix.controls
                : surface.directrix.controls;
    // ADR-083 Wave 2: relative to the directrix's extent (1e-12 at unit).
    const tol = copyMatchTolerance(scaleFor(controls), magnitudeFor(controls));
    for (const c of controls) {
        if (c.distanceTo(vertex.position) <= tol) return true;
    }
    return false;
}

/**
 * Analyze a `translate-vertex` edit. Three cases:
 *
 *  - The vertex coincides with a directrix control (the
 *    construction-compatible case) → check that the post-edit
 *    directrix's `c'(t)` stays non-zero. Permit if so; reject if not.
 *  - The vertex is a boundary corner of the face but NOT a directrix
 *    control → the boundary corners are derived samples `S(t_i,
 *    s_j)`; moving them is incompatible with the construction.
 *    Reject with `convert-to-ruled` proposal.
 *  - The vertex is not on this face → permit.
 */
function analyzeTranslateVertex(
    face: Face,
    vertex: Vertex,
    delta: Vector3,
    mesh: HalfEdgeMesh,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isTangentDevelopable(face.surface)) {
        return {
            resultKind: 'tangent-developable',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Tangent-developable policy invoked on a non-tangent-developable face; permitted as a defensive default.',
        };
    }
    const onBoundary = boundaryVertices(face, mesh).includes(vertex);
    const isDirectrixControl = vertexCoincidentWithDirectrixControl(face.surface, vertex);
    if (!onBoundary && !isDirectrixControl) {
        return {
            resultKind: 'tangent-developable',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Vertex is neither on this face nor a directrix control; the tangent-developable invariant is unaffected.',
        };
    }
    if (isDirectrixControl) {
        const minMagAfter = minDirectrixTangentAfterControlTranslate(face.surface, vertex.position, delta);
        // ADR-083 Wave 3: |c′(t)| is a length (t ∈ [0, 1]), so the floor is
        // relative to the directrix's extent: 1e-12 at unit extent, as
        // `zeroVectorLength` was.
        const tangentFloor = degenerateDistanceFloor(
            scaleFor(face.surface.directrix.controls),
            TOLERANCES.zeroVectorLength,
        );
        if (minMagAfter < tangentFloor) {
            return {
                resultKind: 'tangent-developable',
                brokenInvariants: [
                    {
                        invariant: 'tangent-developable-construction',
                        severity: 'error',
                        magnitude: minMagAfter,
                        detail:
                            `Post-edit directrix sample of |c'(t)| drops to ${minMagAfter.toExponential(3)} ` +
                            `(zero-vector floor ${tangentFloor.toExponential(3)}); the surface would degenerate.`,
                    },
                ],
                permitted: 'reject',
                userExplanation:
                    'This edit would collapse the directrix tangent to zero in part of its range. The tangent-developable surface would degenerate.',
                proposals: [convertToRuledProposal(edit)],
            };
        }
        return {
            resultKind: 'tangent-developable',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Directrix control translation reshapes the surface; the tangent-developable invariant is preserved (|c\'(t)| remains non-zero).',
        };
    }
    // Boundary corner (not a directrix control) — incompatible with
    // the surface-from-directrix construction.
    return {
        resultKind: 'tangent-developable',
        brokenInvariants: [
            {
                invariant: 'tangent-developable-construction',
                severity: 'error',
                detail: 'Boundary corner is a derived sample S(t_i, s_j); translating it would break the directrix-defines-surface construction.',
            },
        ],
        permitted: 'reject',
        userExplanation:
            'This vertex is a corner sample of the tangent-developable surface; moving it is not compatible with the directrix-defines-surface construction.',
        proposals: [convertToRuledProposal(edit)],
    };
}

/**
 * Analyze a `translate-edge` edit. The two endpoints both translate
 * by the same delta; the edge runs along either a constant-`s`
 * (Bezier boundary) or constant-`t` (ruling) curve. Either way, the
 * endpoints are derived samples — translating them is incompatible
 * with the construction.
 *
 * For Phase A we reject uniformly with the `convert-to-ruled`
 * proposal. The Phase B path may relax this if the user wants to
 * preserve the directrix and re-derive only the boundary.
 */
function analyzeTranslateEdge(face: Face, edge: HalfEdge, edit: TopologyEdit): EditAnalysis {
    if (!isTangentDevelopable(face.surface)) {
        return {
            resultKind: 'tangent-developable',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Tangent-developable policy invoked on a non-tangent-developable face; permitted as a defensive default.',
        };
    }
    // If the edge has nothing to do with this face, permit (defensive;
    // the caller's dispatch is the source of truth).
    if (!facesAroundEdge(edge).includes(face)) { // every face on it (ADR-110 phase 2)
        return {
            resultKind: 'tangent-developable',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Edge is not on this tangent-developable face; the invariant is unaffected.',
        };
    }
    return {
        resultKind: 'tangent-developable',
        brokenInvariants: [
            {
                invariant: 'tangent-developable-construction',
                severity: 'error',
                detail: 'Boundary edge endpoints are derived samples; translating them would break the directrix-defines-surface construction.',
            },
        ],
        permitted: 'reject',
        userExplanation:
            'Cannot translate a boundary edge of a tangent-developable face. The boundary is derived from the directrix; edit the directrix instead.',
        proposals: [convertToRuledProposal(edit)],
    };
}

/**
 * Analyze a `delete-edge` or `collapse-edge` edit. Both would break
 * the boundary loop's correspondence to the surface's `(t, s)`
 * rectangle. Reject uniformly with `convert-to-ruled`.
 */
function analyzeBoundaryReducingEdit(edit: TopologyEdit): EditAnalysis {
    return {
        resultKind: 'tangent-developable',
        brokenInvariants: [
            {
                invariant: 'tangent-developable-construction',
                severity: 'error',
                detail: 'Boundary topology change would decouple the half-edge loop from the surface\'s (t, s) rectangle.',
            },
        ],
        permitted: 'reject',
        userExplanation:
            'Cannot delete or collapse a boundary edge of a tangent-developable face. Its edges follow the curve it was made from.',
        proposals: [convertToRuledProposal(edit)],
    };
}

/** @internal */
export const TANGENT_DEVELOPABLE_POLICY: FaceKindInvariantPolicy = {
    kind: 'tangent-developable',
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
                return analyzeTranslateVertex(face, edit.vertex, edit.delta, mesh, edit);
            case 'translate-edge':
                return analyzeTranslateEdge(face, edit.edge, edit);
            case 'translate-face':
                return {
                    resultKind: 'tangent-developable',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation:
                        'Rigid translation moves the entire surface (directrix and boundary) by the same offset; the tangent-developable construction is preserved.',
                };
            case 'rotate-face':
                return {
                    resultKind: 'tangent-developable',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation:
                        'Rigid rotation transforms the directrix and boundary together; the tangent-developable construction is preserved.',
                };
            case 'split-face-by-edge':
                return {
                    resultKind: 'tangent-developable',
                    brokenInvariants: [
                        {
                            invariant: 'tangent-developable-construction',
                            severity: 'error',
                            detail: 'Splitting a tangent-developable face is not well-defined: the directrix cannot be split unambiguously into matching halves.',
                        },
                    ],
                    permitted: 'reject',
                    userExplanation:
                        'Splitting a tangent-developable face is not supported. Convert both halves to ruled surfaces first to perform the split.',
                    proposals: [convertBothHalvesToRuledProposal(edit)],
                };
            case 'split-face-by-loop':
                return {
                    resultKind: 'tangent-developable',
                    brokenInvariants: [
                        {
                            invariant: 'tangent-developable-construction',
                            severity: 'error',
                            detail: 'Inner-loop trim is not in the v1 admission scope for tangent-developable faces.',
                        },
                    ],
                    permitted: 'reject',
                    userExplanation:
                        'Adding an inner loop (hole) to a tangent-developable face is not supported in v1. Convert to a ruled surface first.',
                    proposals: [convertToRuledProposal(edit)],
                };
            case 'merge-faces-across-edge':
                return {
                    resultKind: 'tangent-developable',
                    brokenInvariants: [
                        {
                            invariant: 'tangent-developable-construction',
                            severity: 'error',
                            detail: 'Merging across a tangent-developable face boundary cannot preserve the directrix-defines-surface construction.',
                        },
                    ],
                    permitted: 'reject',
                    userExplanation:
                        'Cannot merge a tangent-developable face with an adjacent face. The merged region would not be tangent-developable.',
                    proposals: [convertToRuledProposal(edit)],
                };
            case 'delete-edge':
                return analyzeBoundaryReducingEdit(edit);
            case 'collapse-edge':
                return analyzeBoundaryReducingEdit(edit);
        }
    },
};

