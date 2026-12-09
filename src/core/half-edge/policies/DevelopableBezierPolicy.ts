/**
 * ADR-043 Phase A — `developable-bezier` face-kind invariant-
 * preserving policy.
 *
 * A developable-bezier face is a (1, 3) ruled blend of two cubic
 * Bezier rails subject to the Lang–Röschel ladder coplanarity
 * constraint (ADR-009 F2). The face carries three invariants:
 *
 *  - `lang-roschel-developable` — the eight rail control points
 *    satisfy the two-condition test after Shelden (ladder coplanarity + (for
 *    rational rails) weight-proportionality).
 *  - `rail-bezier-degree-cubic` — both rails are cubic Bezier curves
 *    (`bezier-cubic` or `rational-bezier-cubic`).
 *  - `bilinear-ruled` — the underlying patch is a (1, 3) bilinear
 *    blend of the two rails (inherited from the ruled invariant).
 *
 * Per ADR-043's developable-bezier section:
 *
 *  - Rail control-point translation → re-compute Lang–Röschel residuals.
 *    Branch on the magnitude:
 *      - max residual `< TOLERANCES.developability` → permit.
 *      - max residual `< 10 × TOLERANCES.developability` → `confirm`
 *        with the magnitude shown.
 *      - max residual `≥ 10 × TOLERANCES.developability` → `confirm`
 *        with proposal `accept-as-ruled` (re-tag as ruled to drop
 *        the developability invariant).
 *  - Split by edge → both halves inherit developable-bezier. Surface
 *    a warning if Lang–Röschel breaks on either half.
 *  - Merge with adjacent developable-bezier or ruled → check Lang–
 *    Röschel on merged pair; warn if broken.
 *  - Translate / rotate face → permit (rigid transform of a Lang–
 *    Röschel-compliant pair is still Lang–Röschel compliant).
 *  - Translate-edge → defer to vertex translates (both endpoints).
 *  - Delete-edge / collapse-edge → permit; the face's invariant
 *    survives the boundary reduction.
 */
import { Vector3 } from '../../math/linear';
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from '../HalfEdgeMesh';
import type {
    FaceKindInvariantPolicy,
    TopologyEdit,
    EditAnalysis,
    EditProposal,
    ConstraintViolation,
} from '../FaceKindInvariantPolicy';
import { isDevelopableBezier } from '../FaceSurface';
import { isBezier, isRationalBezier } from '../EdgeCurve';
import { TOLERANCES } from '../../math/KernelTolerances';
import { rulingTwistRatio } from '../../math/RulingTwist';
import { copyMatchTolerance, scaleFor, magnitudeFor } from '../../math/ScaleRelativeTolerance';
import { edgeOf, edgeStoresRadialRing } from '../RadialRingCore';

/**
 * Severity band for the residual magnitude vs the developability
 * tolerance. ADR-043 specifies three bands:
 *  - `'pristine'` — under the tolerance → permit.
 *  - `'drift'`   — between 1× and 10× the tolerance → confirm with
 *      diagnostic but no kind change suggested.
 *  - `'broken'`  — above 10× the tolerance → confirm with proposal
 *      `accept-as-ruled` (re-tag the face).
 */
type ResidualBand = 'pristine' | 'drift' | 'broken';

/** Bucket a residual magnitude into one of the three ADR-043 bands. */
function classifyResidual(magnitude: number): ResidualBand {
    if (magnitude < TOLERANCES.developability) return 'pristine';
    if (magnitude < 10 * TOLERANCES.developability) return 'drift';
    return 'broken';
}

/**
 * Inner Lang–Röschel verdict — pure on a pair of cubic Bezier control
 * polygons. Returns the worst of the three rung ratios `j ∈ {0, 1, 2}`
 * and the ruling twist (`rulingTwistRatio`, which the ladder does not
 * imply: every control quad can be planar while the rulings twist). Used
 * to evaluate hypothetical edits
 * without instantiating mock half-edges; mirrors the geometric
 * portion of `BezierMath.isLangRoschelDevelopable` (the
 * weight-proportionality portion is checked separately in
 * `weightProportionalityResidual` when at least one rail is rational).
 *
 * Returns `Infinity` when any rung's ruling magnitude is below
 * `TOLERANCES.minRulingMagnitude` — a degenerate ruling makes the
 * developability verdict meaningless, and `Infinity` ensures the
 * `'broken'` band is selected.
 */
function ladderResidual(
    aControls: readonly [Vector3, Vector3, Vector3, Vector3],
    bControls: readonly [Vector3, Vector3, Vector3, Vector3],
    aWeights?: readonly [number, number, number, number],
    bWeights?: readonly [number, number, number, number],
): number {
    let worst = 0;
    for (let j = 0; j < 3; j++) {
        const e = new Vector3().subVectors(aControls[j + 1], aControls[j]);
        const dj = new Vector3().subVectors(bControls[j], aControls[j]);
        const djp1 = new Vector3().subVectors(bControls[j + 1], aControls[j + 1]);
        const dMag = dj.length();
        const dp1Mag = djp1.length();
        if (dMag < TOLERANCES.minRulingMagnitude) return Infinity;
        if (dp1Mag < TOLERANCES.minRulingMagnitude) return Infinity;
        const triple = e.dot(new Vector3().crossVectors(dj, djp1));
        const eMag = e.length();
        const denom = eMag * dMag * dp1Mag;
        const ratio = denom < TOLERANCES.minRulingMagnitude ? 0 : Math.abs(triple) / denom;
        if (ratio > worst) worst = ratio;
    }
    return Math.max(worst, rulingTwistRatio(aControls, bControls, aWeights, bWeights));
}

/**
 * Weight-proportionality residual for a pair of rational Bezier rails.
 * Returns the worst `|k_j - k_ref| / k_ref` deviation across the four
 * weights, with `k_j = w_B[j] / w_A[j]` and `k_ref = k_0`. Mirrors
 * the geometric portion of `BezierMath.isLangRoschelDevelopable`.
 *
 * Returns `Infinity` on non-positive weights (the rational form
 * requires `w > 0`).
 */
function weightProportionalityResidual(
    aWeights: readonly [number, number, number, number],
    bWeights: readonly [number, number, number, number],
): number {
    for (let j = 0; j < 4; j++) {
        if (!(aWeights[j] > 0)) return Infinity;
        if (!(bWeights[j] > 0)) return Infinity;
    }
    const kRef = bWeights[0] / aWeights[0];
    let worst = 0;
    for (let j = 0; j < 4; j++) {
        const kj = bWeights[j] / aWeights[j];
        const dev = Math.abs(kj - kRef) / kRef;
        if (dev > worst) worst = dev;
    }
    return worst;
}

/**
 * Extract `(controls, weights)` from a cubic Bezier rail curve. The
 * weights are `[1, 1, 1, 1]` for non-rational rails. Returns null
 * when the curve is not a cubic Bezier — guarded by the face's
 * `rail-bezier-degree-cubic` invariant, so this branch should not
 * fire in practice.
 */
function railControlsAndWeights(curve: HalfEdge['curve']):
    | { controls: readonly [Vector3, Vector3, Vector3, Vector3]; weights: readonly [number, number, number, number]; isRational: boolean }
    | null {
    if (isBezier(curve)) {
        return {
            controls: curve.controls,
            weights: [1, 1, 1, 1],
            isRational: false,
        };
    }
    if (isRationalBezier(curve)) {
        return {
            controls: curve.controls as readonly [Vector3, Vector3, Vector3, Vector3],
            weights: curve.weights as readonly [number, number, number, number],
            isRational: true,
        };
    }
    return null;
}

/**
 * Snapshot a rail's controls and apply a hypothetical translate to
 * any control matching `originalPos` (within {@link copyMatchTolerance} of
 * the rail's extent, ADR-083 Wave 2: 1e-12 at unit extent).
 * Returns the snapshot — the original curve is NOT mutated.
 *
 * In practice the only "control = vertex" cases are P0 and P3 (the
 * curve endpoints). Interior controls P1/P2 are off-curve handles
 * and do not correspond to mesh vertices. The match-by-position
 * approach is robust against the curve's twin-sharing convention
 * (the kernel stores a single `controls` array on the shared curve;
 * either half-edge may point at it).
 */
function translatedControls(
    controls: readonly [Vector3, Vector3, Vector3, Vector3],
    originalPos: Vector3,
    delta: Vector3,
): [Vector3, Vector3, Vector3, Vector3] {
    const out: [Vector3, Vector3, Vector3, Vector3] = [
        controls[0].clone(),
        controls[1].clone(),
        controls[2].clone(),
        controls[3].clone(),
    ];
    const tol = copyMatchTolerance(scaleFor(controls), magnitudeFor(controls));
    for (let i = 0; i < 4; i++) {
        if (out[i].distanceTo(originalPos) <= tol) {
            out[i].add(delta);
        }
    }
    return out;
}

/**
 * Build the standard `accept-as-ruled` proposal — the user accepts a
 * residual that violates developability, and the kernel re-tags the
 * face as `ruled` (dropping the Lang–Röschel invariant). The
 * transformed edit is the original edit; the proposal-id signals
 * the kind change to the consumer.
 */
function acceptAsRuledProposal(edit: TopologyEdit): EditProposal {
    return {
        id: 'accept-as-ruled',
        label: 'Accept as ruled (drop developability)',
        transformedEdit: edit,
    };
}

/**
 * Construct the standard EditAnalysis for a residual magnitude. The
 * three bands (pristine / drift / broken) drive the verdict directly.
 */
function analysisFromResidual(
    edit: TopologyEdit,
    residual: number,
    invariant: ConstraintViolation['invariant'],
): EditAnalysis {
    const band = classifyResidual(residual);
    if (band === 'pristine') {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                `Edit preserves developability (residual ${residual.toExponential(3)} < tolerance ${TOLERANCES.developability.toExponential(3)}).`,
        };
    }
    if (band === 'drift') {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [
                {
                    invariant,
                    severity: 'warning',
                    magnitude: residual,
                    detail:
                        `Developability residual ${residual.toExponential(3)} drifts above tolerance ` +
                        `${TOLERANCES.developability.toExponential(3)} but stays within 10× the budget.`,
                },
            ],
            permitted: 'confirm',
            userExplanation:
                `This edit produces a developability residual of ${residual.toExponential(3)} (tolerance ${TOLERANCES.developability.toExponential(3)}). ` +
                'The face stays nominally developable but the geometry drifts from the constraint.',
        };
    }
    // 'broken'
    return {
        resultKind: 'developable-bezier',
        brokenInvariants: [
            {
                invariant,
                severity: 'warning',
                magnitude: residual,
                detail:
                    `Developability residual ${residual.toExponential(3)} exceeds 10× the tolerance ` +
                    `(${(10 * TOLERANCES.developability).toExponential(3)}); the patch is no longer developable.`,
            },
        ],
        permitted: 'confirm',
        userExplanation:
            `Residual: ${residual.toExponential(3)} (tolerance: ${TOLERANCES.developability.toExponential(3)}). ` +
            'The face will no longer be developable. Accept to re-tag the face as a ruled surface and drop the developability constraint.',
        proposals: [acceptAsRuledProposal(edit)],
    };
}

/**
 * Analyze a `translate-vertex` edit. Construct the hypothetical
 * post-translate rail control polygons (translating any control
 * coinciding with the vertex's pre-edit position) and re-compute the
 * Lang–Röschel residuals. The worst of the geometric residual and the
 * weight-proportionality residual (when rational) drives the band.
 *
 * If the vertex is not incident to either rail, the rails are
 * unchanged; permit.
 */
function analyzeTranslateVertex(
    face: Face,
    vertex: Vertex,
    delta: Vector3,
    mesh: HalfEdgeMesh,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isDevelopableBezier(face.surface)) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Developable-bezier policy invoked on a non-developable-bezier face; permitted as a defensive default.',
        };
    }
    const { railA, railB } = face.surface;
    const aData = railControlsAndWeights(railA.curve);
    const bData = railControlsAndWeights(railB.curve);
    if (!aData || !bData) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [
                {
                    invariant: 'rail-bezier-degree-cubic',
                    severity: 'error',
                    detail: 'One or both rails are not cubic Beziers; the developable-bezier invariant is already broken.',
                },
            ],
            permitted: 'reject',
            userExplanation: 'This face has a non-cubic-Bezier rail and is malformed; the edit cannot be analyzed.',
        };
    }
    const verts = mesh.getFaceVertices(face, 'outer');
    if (!verts.includes(vertex)) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Vertex is not on this developable-bezier face; the Lang–Röschel residual is unaffected.',
        };
    }
    const aControlsNew = translatedControls(aData.controls, vertex.position, delta);
    const bControlsNew = translatedControls(bData.controls, vertex.position, delta);
    const geomResidual = ladderResidual(aControlsNew, bControlsNew, aData.weights, bData.weights);
    let residual = geomResidual;
    if (aData.isRational || bData.isRational) {
        // Vertex translation does not change weights; the weight
        // residual is the pre-edit value and stays constant. Include
        // it for completeness.
        const weightResidual = weightProportionalityResidual(aData.weights, bData.weights);
        residual = Math.max(geomResidual, weightResidual);
    }
    return analysisFromResidual(edit, residual, 'lang-roschel-developable');
}

/**
 * Analyze a `translate-edge` edit. Both endpoints translate by the
 * same `delta`; the rail control polygons update at both endpoints
 * that match either endpoint's pre-edit position. Compose by
 * translating sequentially in a fresh snapshot.
 */
function analyzeTranslateEdge(
    face: Face,
    edge: HalfEdge,
    delta: Vector3,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isDevelopableBezier(face.surface)) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Developable-bezier policy invoked on a non-developable-bezier face; permitted as a defensive default.',
        };
    }
    const { railA, railB } = face.surface;
    const aData = railControlsAndWeights(railA.curve);
    const bData = railControlsAndWeights(railB.curve);
    if (!aData || !bData) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [
                {
                    invariant: 'rail-bezier-degree-cubic',
                    severity: 'error',
                    detail: 'One or both rails are not cubic Beziers; the developable-bezier invariant is already broken.',
                },
            ],
            permitted: 'reject',
            userExplanation: 'This face has a non-cubic-Bezier rail and is malformed; the edit cannot be analyzed.',
        };
    }
    const origin = edge.twin?.vertex.position;
    const dest = edge.vertex.position;
    if (!origin) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Edge has no twin; the developability residual cannot be evaluated.',
        };
    }
    // Translate both endpoints' matching controls.
    let aControlsNew = translatedControls(aData.controls, origin, delta);
    aControlsNew = translatedControls(aControlsNew as readonly [Vector3, Vector3, Vector3, Vector3], dest, delta);
    let bControlsNew = translatedControls(bData.controls, origin, delta);
    bControlsNew = translatedControls(bControlsNew as readonly [Vector3, Vector3, Vector3, Vector3], dest, delta);
    const geomResidual = ladderResidual(aControlsNew, bControlsNew, aData.weights, bData.weights);
    let residual = geomResidual;
    if (aData.isRational || bData.isRational) {
        residual = Math.max(geomResidual, weightProportionalityResidual(aData.weights, bData.weights));
    }
    return analysisFromResidual(edit, residual, 'lang-roschel-developable');
}

/**
 * Analyze a `split-face-by-edge` edit. ADR-043 says both halves
 * inherit the developable-bezier kind, with Lang–Röschel checked on
 * each half. For Phase A we approximate: a split that runs from
 * rail-A to rail-B produces two halves whose rails are slices of the
 * originals. The Lang–Röschel ladder on each half is a
 * sub-restriction of the original ladder (Bezier subdivision
 * preserves the rung-coplanarity property by construction), so the
 * residual on each half cannot exceed the residual of the parent.
 * We surface a warning when the parent residual is already above
 * tolerance; otherwise permit.
 *
 * The Phase A policy DOES NOT compute the post-split control nets
 * (that requires Bezier subdivision). Phase B can refine this once
 * the kernel has a mutation API for the split that produces the
 * actual sub-rail curves.
 */
function analyzeSplitFaceByEdge(face: Face, edit: TopologyEdit): EditAnalysis {
    if (!isDevelopableBezier(face.surface)) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Developable-bezier policy invoked on a non-developable-bezier face; permitted as a defensive default.',
        };
    }
    const { railA, railB } = face.surface;
    const aData = railControlsAndWeights(railA.curve);
    const bData = railControlsAndWeights(railB.curve);
    if (!aData || !bData) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [
                {
                    invariant: 'rail-bezier-degree-cubic',
                    severity: 'error',
                    detail: 'One or both rails are not cubic Beziers.',
                },
            ],
            permitted: 'reject',
            userExplanation: 'This face has a non-cubic-Bezier rail and cannot be analyzed.',
        };
    }
    const geomResidual = ladderResidual(aData.controls, bData.controls, aData.weights, bData.weights);
    let residual = geomResidual;
    if (aData.isRational || bData.isRational) {
        residual = Math.max(geomResidual, weightProportionalityResidual(aData.weights, bData.weights));
    }
    if (residual <= TOLERANCES.developability) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Split inherits the developable-bezier invariant on both halves; Bezier subdivision preserves the ladder.',
        };
    }
    return {
        resultKind: 'developable-bezier',
        brokenInvariants: [
            {
                invariant: 'lang-roschel-developable',
                severity: 'warning',
                magnitude: residual,
                detail:
                    `Pre-split Lang–Röschel residual is ${residual.toExponential(3)} ` +
                    `(tolerance ${TOLERANCES.developability.toExponential(3)}); both halves inherit the violation.`,
            },
        ],
        permitted: 'confirm',
        userExplanation:
            'This face is already off the developability budget; splitting will inherit the violation on both halves.',
        proposals: [acceptAsRuledProposal(edit)],
    };
}

/**
 * Analyze a `merge-faces-across-edge` edit. The neighbor's kind
 * matters:
 *  - `developable-bezier` or `ruled` with cubic Bezier rails → the
 *    merged rails are the splices of the parents' rails. ADR-043
 *    says check Lang–Röschel on the merged pair. For Phase A we
 *    surface a `confirm` band when EITHER input residual is
 *    suspicious; permit when both are clean. The Phase B mutation
 *    path will compute the spliced rails and the precise post-merge
 *    residual.
 *  - Anything else → reject (the merged face would not be
 *    developable-bezier).
 */
function analyzeMergeAcrossEdge(face: Face, edge: HalfEdge, edit: TopologyEdit): EditAnalysis {
    if (!isDevelopableBezier(face.surface)) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Developable-bezier policy invoked on a non-developable-bezier face; permitted as a defensive default.',
        };
    }
    // ADR-110 Q3 — an edge another face stands on holds it.
    if (edgeStoresRadialRing(edge)) {
        return { resultKind: 'developable-bezier', brokenInvariants: [], permitted: 'reject', userExplanation: 'Another face stands on this edge; the faces either side are not merged while it is there.' };
    }
    const other = edge.face === face ? edge.twin?.face : edge.face;
    if (!other || other === face) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'reject',
            userExplanation: 'Merge edge has no opposite face (boundary edge).',
        };
    }
    const otherKind = other.surface.kind;
    if (otherKind !== 'developable-bezier' && otherKind !== 'ruled') {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [
                {
                    invariant: 'lang-roschel-developable',
                    severity: 'error',
                    detail: `Adjacent face has surface kind '${otherKind}'; merge cannot preserve developability.`,
                },
            ],
            permitted: 'reject',
            userExplanation: `Cannot merge a developable-bezier face with a '${otherKind}' face.`,
        };
    }
    // Permit; the post-merge residual is a Phase B concern. Surface a
    // diagnostic only if THIS face's residual is itself off-budget —
    // that's a signal worth flagging since the merge inherits the
    // weakest of the two parent residuals at the splice.
    const { railA, railB } = face.surface;
    const aData = railControlsAndWeights(railA.curve);
    const bData = railControlsAndWeights(railB.curve);
    if (!aData || !bData) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Merge across edge; this face has non-cubic rails so the developability residual is not checked.',
        };
    }
    const residual = ladderResidual(aData.controls, bData.controls, aData.weights, bData.weights);
    if (residual > TOLERANCES.developability) {
        return {
            resultKind: 'developable-bezier',
            brokenInvariants: [
                {
                    invariant: 'lang-roschel-developable',
                    severity: 'warning',
                    magnitude: residual,
                    detail:
                        `This face's Lang–Röschel residual is ${residual.toExponential(3)} ` +
                        `(tolerance ${TOLERANCES.developability.toExponential(3)}); merging may amplify the violation.`,
                },
            ],
            permitted: 'confirm',
            userExplanation:
                'This face already deviates from the developability budget; the merged face will inherit and likely amplify the residual.',
            proposals: [acceptAsRuledProposal(edit)],
        };
    }
    return {
        resultKind: 'developable-bezier',
        brokenInvariants: [],
        permitted: 'permit',
        userExplanation:
            'Merge across a continuous splice with an adjacent developable-bezier or ruled face; developability inherited by construction.',
    };
}

/** @internal */
export const DEVELOPABLE_BEZIER_POLICY: FaceKindInvariantPolicy = {
    kind: 'developable-bezier',
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
                return analyzeTranslateVertex(face, edit.vertex, edit.delta, mesh, edit);
            case 'translate-edge':
                return analyzeTranslateEdge(face, edit.edge, edit.delta, edit);
            case 'translate-face':
                return {
                    resultKind: 'developable-bezier',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation:
                        'Rigid translation preserves Lang–Röschel coplanarity (triple-product is translation-invariant).',
                };
            case 'rotate-face':
                return {
                    resultKind: 'developable-bezier',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation:
                        'Rigid rotation preserves Lang–Röschel coplanarity (the ladder triple-product is rotation-invariant).',
                };
            case 'split-face-by-edge':
                return analyzeSplitFaceByEdge(face, edit);
            case 'split-face-by-loop':
                return {
                    resultKind: 'developable-bezier',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation:
                        'Inner loop trims the developable patch without modifying the rails; the Lang–Röschel invariant is unaffected.',
                };
            case 'merge-faces-across-edge':
                return analyzeMergeAcrossEdge(face, edit.edge, edit);
            case 'delete-edge':
                if (isDevelopableBezier(face.surface)) {
                    const { railA, railB } = face.surface;
                    // A half of either rail's edge (ADR-110 phase 2: of any use).
                    if (edgeOf(edit.edge) === edgeOf(railA) || edgeOf(edit.edge) === edgeOf(railB)) {
                        return {
                            resultKind: 'developable-bezier',
                            brokenInvariants: [
                                {
                                    invariant: 'bilinear-ruled',
                                    severity: 'error',
                                    detail: 'Deleting a rail edge breaks the (1, 3)-bilinear-blend construction.',
                                },
                            ],
                            permitted: 'reject',
                            userExplanation:
                                'Cannot delete a rail edge of a developable surface: the surface is built between its two rails.',
                        };
                    }
                }
                return {
                    resultKind: 'developable-bezier',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Deleting a non-rail boundary edge; the Lang–Röschel invariant on the rails is preserved.',
                };
            case 'collapse-edge':
                if (isDevelopableBezier(face.surface)) {
                    const { railA, railB } = face.surface;
                    // A half of either rail's edge (ADR-110 phase 2: of any use).
                    if (edgeOf(edit.edge) === edgeOf(railA) || edgeOf(edit.edge) === edgeOf(railB)) {
                        return {
                            resultKind: 'developable-bezier',
                            brokenInvariants: [
                                {
                                    invariant: 'bilinear-ruled',
                                    severity: 'error',
                                    detail: 'Collapsing a rail edge produces a degenerate Lang–Röschel ladder.',
                                },
                            ],
                            permitted: 'reject',
                            userExplanation:
                                'Cannot collapse a rail edge of a developable surface: the rail would shrink to a point.',
                        };
                    }
                }
                return {
                    resultKind: 'developable-bezier',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Collapsing a non-rail boundary edge; the rails (and the ladder) are unchanged.',
                };
        }
    },
};

