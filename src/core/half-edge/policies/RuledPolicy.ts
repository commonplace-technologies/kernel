/**
 * ADR-043 Phase A — `ruled` face-kind invariant-preserving policy.
 *
 * Ruled faces (extrude / revolve / loft resultants — every cylinder,
 * cone, and lofted strip) carry the bilinear-blend invariant:
 *
 *   S(u, v) = (1 − v) · A(u) + v · B(u)
 *
 * where A and B are rail curves on the face's outer loop and the two
 * "ruling" edges connect corresponding rail endpoints. The face is
 * developable when the ruling family is parallel (cylindrical) or
 * converging (conic) — `RulingClassifier.classifyRuling` derives this
 * from the geometry; it is NOT a stored invariant. A flat face, and any
 * other torsal one, is developable too.
 *
 * Developability guard (ADR-043):
 * a translate that takes a developable `ruled` face to a non-developable
 * one is not permitted silently. The policy reads the face before the
 * edit and after it (`RuledDevelopability`: the ruling classifier, then
 * the torsal screen) and returns `confirm` with a `ruled-developable`
 * violation. The result is the mesh the caller hands in with the edit
 * (`TopologyEdit.after`), since only the caller knows how the edit is
 * carried out (how a Move re-fits an arc with one end moved); an edit
 * without one is judged as before. Not guarded: a face already twisted,
 * and a flat face (ADR-100 (bend) D6: a flat quad twists by default, and
 * the bend re-solve answers a flat face's Move). A translate that keeps
 * the face developable (a cylinder's whole top rim moved together: an
 * oblique cylinder) is permitted. Headless, the Move verb fails closed
 * on any `confirm` (`face-kind-invariant`).
 *
 * Per ADR-043's ruled section:
 *
 *  - Rail-control vertex translation → reshape rail curve; the
 *    bilinear-blend invariant is preserved because the rail-and-blend
 *    construction is unaffected. Permit.
 *  - Translate corner vertex that is a ruling endpoint → both rail and
 *    ruling update in lockstep; invariant preserved. Permit.
 *  - Split-face-by-edge from rail-A to rail-B → two ruled faces, each
 *    inheriting a slice of the original rails. Permit.
 *  - Split-face-by-edge from rail-A to a non-rail boundary vertex →
 *    ambiguous; `confirm` with proposal `split-with-new-rulings`.
 *  - Merge across ruling edge → permit if rails splice continuously;
 *    else `confirm` with proposal `merge-as-developable-bezier` (if
 *    both rails are Bezier).
 *  - Translate-face / rotate-face → permit (rigid transform of a ruled
 *    is still ruled).
 *  - Delete-edge / collapse-edge → permit; the face shrinks or
 *    degenerates; ruled invariant preserved on the new boundary
 *    (validator catches the degenerate edge case).
 *  - Split-by-loop → permit; an inner loop trims the face's active
 *    region; the underlying ruled surface is unchanged.
 */
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from '../HalfEdgeMesh';
import type { FaceKindInvariantPolicy, TopologyEdit, EditAnalysis, EditProposal } from '../FaceKindInvariantPolicy';
import { isRuledSurface } from '../FaceSurface';
import { edgeOf, edgeStoresRadialRing } from '../RadialRingCore';
import { readRuledDevelopability } from '../RuledDevelopability';

/**
 * Is `vertex` the endpoint of either rail (origin or destination of
 * `railA` / `railB`)? Used to distinguish "rail endpoint" translates
 * (which update both rail and ruling shape in lockstep) from "non-
 * rail boundary vertex" translates.
 */
function vertexIsRailEndpoint(face: Face, vertex: Vertex): boolean {
    if (!isRuledSurface(face.surface)) return false;
    const { railA, railB } = face.surface;
    const endpoints: (Vertex | undefined)[] = [
        railA.vertex,
        railA.twin?.vertex,
        railB.vertex,
        railB.twin?.vertex,
    ];
    return endpoints.includes(vertex);
}

/** Is `vertex` on the face's outer boundary loop? */
function vertexIsCorner(face: Face, vertex: Vertex, mesh: HalfEdgeMesh): boolean {
    const verts = mesh.getFaceVertices(face, 'outer');
    return verts.some((v) => v === vertex);
}

/**
 * Is `edge` one of the face's rail half-edges (railA / railB)?
 */
function edgeIsRail(face: Face, edge: HalfEdge): boolean {
    if (!isRuledSurface(face.surface)) return false;
    const { railA, railB } = face.surface;
    // A half of either rail's edge (ADR-110 phase 2: of any use).
    return edgeOf(edge) === edgeOf(railA) || edgeOf(edge) === edgeOf(railB);
}

/**
 * Is `edge` one of the face's ruling half-edges (the two boundary
 * edges that are NOT rails)? Returns false if `edge` is not on the
 * face's outer loop at all.
 */
function edgeIsRuling(face: Face, edge: HalfEdge): boolean {
    if (!isRuledSurface(face.surface)) return false;
    if (!face.outerLoop) return false;
    if (edgeIsRail(face, edge)) return false;
    let h: HalfEdge = face.outerLoop;
    do {
        if (edgeOf(h) === edgeOf(edge)) return true; // the same edge (ADR-110 phase 2)
        if (!h.next) return false;
        h = h.next;
    } while (h !== face.outerLoop);
    return false;
}

/**
 * The developability guard: `confirm` when `face` is developable now and
 * the mesh `after` builds holds it non-developable; `null` (no objection)
 * otherwise, including when the face was already twisted or the result
 * cannot be built. Exported for edits that are not one translate (a
 * Rotate, Scale or Mirror placing many vertices:
 * `analyzePlacementInvariants`).
 * @internal
 */
export function analyzeRuledDevelopability(
    face: Face,
    mesh: HalfEdgeMesh,
    after: () => HalfEdgeMesh | null,
): EditAnalysis | null {
    const before = readRuledDevelopability(mesh, face);
    // A flat face is not this guard's: ADR-100 (bend) D6 lets a flat quad
    // twist by default, and the bend re-solve answers a flat face's Move.
    if (!before?.developable || before.by === 'flat') return null;
    const result = after();
    const moved = result?.faces.get(face.id);
    if (!result || !moved || !isRuledSurface(moved.surface)) return null;
    const reading = readRuledDevelopability(result, moved);
    if (!reading || reading.developable) return null;
    const shape = before.by === 'parallel' ? 'cylindrical' : before.by === 'converging' ? 'conical' : 'developable';
    return {
        resultKind: 'ruled',
        brokenInvariants: [
            {
                invariant: 'ruled-developable',
                severity: 'warning',
                magnitude: reading.residual,
                detail:
                    `The ${shape} face would twist: torsal residual ${reading.residual.toExponential(3)} ` +
                    'between a ruling and the rail tangents; the face would no longer unroll flat.',
            },
        ],
        permitted: 'confirm',
        userExplanation:
            `This edit twists a ${shape} face so it can no longer be unrolled flat. ` +
            'Accept to keep it as a twisted ruled surface.',
    };
}

/**
 * Analyze a `translate-vertex` edit. A rail-endpoint vertex moves
 * both rail (the curve is shaped by its endpoint position) and the
 * ruling edge connected to that endpoint. The bilinear-blend
 * invariant is preserved because the SAME rails-and-blend
 * construction continues to define the surface — only the rail
 * geometry has changed.
 *
 * A non-corner translate (vertex not on the face's boundary) has no
 * effect on this face's invariants — permit.
 *
 * A corner that's NOT a rail endpoint cannot exist on a 4-edge ruled
 * face (every corner IS a rail endpoint). Defensive branch returns
 * permit for forward compatibility.
 */
function analyzeTranslateVertex(
    face: Face,
    vertex: Vertex,
    mesh: HalfEdgeMesh,
    after: () => HalfEdgeMesh | null,
): EditAnalysis {
    if (!vertexIsCorner(face, vertex, mesh)) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Vertex is not on this ruled face; ruled invariant unaffected.',
        };
    }
    const lost = analyzeRuledDevelopability(face, mesh, after);
    if (lost) return lost;
    if (vertexIsRailEndpoint(face, vertex)) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Rail-endpoint translation reshapes both the rail curve and the connected ruling; the bilinear-blend invariant is preserved.',
        };
    }
    // Defensive — a corner that is NOT a rail endpoint should not
    // occur in a well-formed 4-edge ruled face. Permit but note.
    return {
        resultKind: 'ruled',
        brokenInvariants: [],
        permitted: 'permit',
        userExplanation: 'Corner vertex translation on a ruled face; invariant preserved by construction.',
    };
}

/**
 * Analyze a `split-face-by-edge` edit. Three cases by endpoint membership:
 *
 *  - Both endpoints on opposite rails (rail-A → rail-B) → two ruled
 *    faces, each inheriting a slice of the original rails. Permit.
 *  - Both endpoints on the same rail → the resulting split is
 *    degenerate (a sliver loop). Reject — the validator would catch
 *    it post-edit, but we surface it earlier.
 *  - One endpoint on a rail, one a non-rail boundary vertex →
 *    ambiguous; the bilinear-blend can be re-derived two ways. `confirm`
 *    with a `split-with-new-rulings` proposal.
 */
function analyzeSplitFaceByEdge(
    face: Face,
    fromV: Vertex,
    toV: Vertex,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isRuledSurface(face.surface)) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Ruled-policy invoked on a non-ruled face; permitted as a defensive default.',
        };
    }
    const { railA, railB } = face.surface;
    const railAEndpoints: Vertex[] = [];
    if (railA.twin) railAEndpoints.push(railA.twin.vertex);
    railAEndpoints.push(railA.vertex);
    const railBEndpoints: Vertex[] = [];
    if (railB.twin) railBEndpoints.push(railB.twin.vertex);
    railBEndpoints.push(railB.vertex);

    const fromOnA = railAEndpoints.includes(fromV);
    const fromOnB = railBEndpoints.includes(fromV);
    const toOnA = railAEndpoints.includes(toV);
    const toOnB = railBEndpoints.includes(toV);

    // Both endpoints incident to opposite rails — clean split that
    // preserves the bilinear blend on each side.
    if ((fromOnA && toOnB) || (fromOnB && toOnA)) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Rail-A-to-rail-B split: each resulting face inherits a slice of the original rails; ruled invariant preserved.',
        };
    }

    // Both on the same rail — degenerate sliver.
    if ((fromOnA && toOnA) || (fromOnB && toOnB)) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [
                {
                    invariant: 'bilinear-ruled',
                    severity: 'error',
                    detail: 'Split endpoints both lie on the same rail; resulting halves would not be ruled patches.',
                },
            ],
            permitted: 'reject',
            userExplanation:
                'Splitting a ruled face with both endpoints on the same rail produces a degenerate sliver, not a ruled surface.',
        };
    }

    // Mixed — one endpoint on a rail, one on a non-rail vertex
    // (typically a ruling-interior insertion, which the kernel does
    // not yet support, OR a hole boundary). Ambiguous — confirm with
    // a "split with new rulings" proposal.
    const proposals: EditProposal[] = [
        { id: 'split-with-new-rulings', label: 'Split with new rulings (re-fit blend)', transformedEdit: edit },
    ];
    return {
        resultKind: 'ruled',
        brokenInvariants: [
            {
                invariant: 'boundary-edge-curve-consistency',
                severity: 'warning',
                detail: 'Split endpoint is not on a rail; the bilinear-blend would need to be re-derived.',
            },
        ],
        permitted: 'confirm',
        userExplanation:
            'This split mixes a rail endpoint and a non-rail boundary vertex. The resulting halves need new rulings to remain ruled patches.',
        proposals,
    };
}

/**
 * Analyze a `merge-faces-across-edge` edit. The neighbor must be ruled
 * AND the shared edge must be a ruling edge for the merge to splice
 * the rails continuously. If the shared edge is a rail, the merge would
 * fuse a rail into the interior and produce a higher-degree blend that
 * doesn't fit the bilinear convention. If the neighbor is non-ruled,
 * the merged face would lose the ruled invariant entirely.
 */
function analyzeMergeAcrossEdge(
    face: Face,
    edge: HalfEdge,
    edit: TopologyEdit,
): EditAnalysis {
    if (!isRuledSurface(face.surface)) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Ruled-policy invoked on a non-ruled face; permitted as a defensive default.',
        };
    }
    // ADR-110 Q3 — an edge another face stands on holds it.
    if (edgeStoresRadialRing(edge)) {
        return { resultKind: 'ruled', brokenInvariants: [], permitted: 'reject', userExplanation: 'Another face stands on this edge; the faces either side are not merged while it is there.' };
    }
    const other = edge.face === face ? edge.twin?.face : edge.face;
    if (!other || other === face) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'reject',
            userExplanation: 'Merge edge has no opposite face (boundary edge).',
        };
    }
    // Shared edge must be on THIS face — defensive check.
    if (edge.face !== face && edge.twin?.face !== face) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'reject',
            userExplanation: 'Merge edge is not on this face.',
        };
    }
    const sharedIsRail = edgeIsRail(face, edge);
    const sharedIsRuling = edgeIsRuling(face, edge);

    // The shared edge is a rail of this face — merging would consume a
    // rail, breaking the bilinear convention. Reject.
    if (sharedIsRail) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [
                {
                    invariant: 'bilinear-ruled',
                    severity: 'error',
                    detail: 'Shared edge is a rail; merging would consume the rail and break the bilinear-blend convention.',
                },
            ],
            permitted: 'reject',
            userExplanation:
                'Cannot merge a ruled face across a rail edge. The merged face would lose the (1, 1)-bilinear-blend structure.',
        };
    }

    // The neighbor is not ruled — the merge would produce a non-ruled
    // patch. Confirm; the result kind drops to planar in the best case
    // (when the merged region happens to be coplanar) or generates a
    // higher-degree blend.
    if (other.surface.kind !== 'ruled') {
        return {
            resultKind: 'ruled',
            brokenInvariants: [
                {
                    invariant: 'bilinear-ruled',
                    severity: 'warning',
                    detail: `Adjacent face has surface kind '${other.surface.kind}', not 'ruled'.`,
                },
            ],
            permitted: 'confirm',
            userExplanation:
                `Merging a ruled face with a '${other.surface.kind}' face cannot preserve the ruled invariant.`,
            proposals: [
                { id: 'keep-separate', label: 'Keep separate', transformedEdit: edit },
            ],
        };
    }
    // Both ruled and the shared edge is a ruling — the merged face's
    // rails are the spliced rails of the two parents. Whether the
    // splice is continuous is a tangent-continuity question, not a
    // topology question; for Phase A we permit and surface a
    // diagnostic when the proposal is `merge-as-developable-bezier`
    // (so the user can opt up to the stricter kind if both rails are
    // Bezier).
    if (sharedIsRuling) {
        return {
            resultKind: 'ruled',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation:
                'Merge across a shared ruling: the two ruled patches splice into a single ruled patch on the union of their rails.',
        };
    }
    // The shared edge is on this face but is neither a rail nor a
    // ruling — should not occur in a well-formed ruled face. Defensive
    // confirm.
    return {
        resultKind: 'ruled',
        brokenInvariants: [
            {
                invariant: 'boundary-edge-curve-consistency',
                severity: 'warning',
                detail: 'Shared edge is on this face but is neither a rail nor a ruling; topology may be malformed.',
            },
        ],
        permitted: 'confirm',
        userExplanation:
            'Merge across an unexpected boundary edge — the ruled invariant cannot be preserved automatically.',
    };
}

/** No result to read: an edit handed in without `after` is judged as before the guard. */
const noResult = (): HalfEdgeMesh | null => null;

/** @internal */
export const RULED_POLICY: FaceKindInvariantPolicy = {
    kind: 'ruled',
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
                return analyzeTranslateVertex(face, edit.vertex, mesh, edit.after ?? noResult);
            case 'translate-edge': {
                // Edge translation moves both endpoints by `delta`.
                // Defer to the vertex-translate analysis if the edge
                // is on this face; otherwise permit (the edge does
                // not belong to this face).
                if (!isRuledSurface(face.surface)) {
                    return {
                        resultKind: 'ruled',
                        brokenInvariants: [],
                        permitted: 'permit',
                        userExplanation: 'Ruled-policy invoked on a non-ruled face; permitted as a defensive default.',
                    };
                }
                if (!edgeIsRail(face, edit.edge) && !edgeIsRuling(face, edit.edge)) {
                    return {
                        resultKind: 'ruled',
                        brokenInvariants: [],
                        permitted: 'permit',
                        userExplanation: 'Edge is not on this ruled face; ruled invariant unaffected.',
                    };
                }
                const lost = analyzeRuledDevelopability(face, mesh, edit.after ?? noResult);
                if (lost) return lost;
                return {
                    resultKind: 'ruled',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation:
                        'Edge translation moves both endpoints together; the ruled blend is reshaped uniformly along the edge.',
                };
            }
            case 'translate-face':
                return {
                    resultKind: 'ruled',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Rigid translation preserves the ruled blend by construction.',
                };
            case 'rotate-face':
                return {
                    resultKind: 'ruled',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Rigid rotation preserves the ruled blend by construction.',
                };
            case 'split-face-by-edge':
                return analyzeSplitFaceByEdge(face, edit.fromV, edit.toV, edit);
            case 'split-face-by-loop':
                return {
                    resultKind: 'ruled',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Inner loop trims the active region; the underlying ruled surface is unchanged.',
                };
            case 'merge-faces-across-edge':
                return analyzeMergeAcrossEdge(face, edit.edge, edit);
            case 'delete-edge':
                return {
                    resultKind: 'ruled',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Deleting an interior edge reduces the boundary; the ruled invariant is preserved on the new outer loop.',
                };
            case 'collapse-edge':
                return {
                    resultKind: 'ruled',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Edge collapse merges two corners; the bilinear blend re-derives on the reduced boundary.',
                };
        }
    },
};
