/**
 * ADR-043 policy for the ADR-026 Phase 4c `host-patch` face kind.
 *
 * A `host-patch` face (a window pane or a decal) has no geometry of its
 * own: it is the region of its host's rail-pair surface bounded by its
 * loops, and its boundary edges are `SurfaceTrim`s on that host (or host
 * rulings). Its one kind invariant is therefore **host incidence**: every
 * boundary vertex stays on the host surface, at the `(u, v)` its trims
 * name. Any edit that moves a boundary vertex on its own lifts the patch
 * off the wall — its trims would still evaluate to the old points while
 * the vertex sits somewhere else (validator rule 15(c)).
 *
 * Per edit kind:
 *
 *  - Translate a boundary vertex / edge, or translate / rotate the patch
 *    itself by a non-zero amount → **reject**. The way to move a pane is
 *    to re-draw it (or, for a decal, to move its descriptor center — a
 *    4c-3b op), not to drag its corners through space.
 *  - The same edits with a zero delta / angle, or on a vertex that is not
 *    on the patch → permit.
 *  - Split by loop → permit: a nested decal names the SAME rail host
 *    (ADR-026 §4c.7), so the patch stays a patch.
 *  - Split by edge → confirm: the kernel's split mints a straight edge,
 *    which is on the host only if it happens to be a ruling; the new edge
 *    has to be re-tagged as a trim for both halves to stay patches.
 *  - Merge across an edge → permit when the neighbor is the rail host
 *    itself (healing the opening — the result is the host's own kind) or
 *    another patch on the same host with the same offset; otherwise
 *    reject (the merged face would straddle two surfaces).
 *  - Delete edge → permit (the face retracts or heals into a neighbor;
 *    the validator re-checks rule 18 on the result).
 *  - Collapse edge → reject when the edge is on the patch (collapsing
 *    moves a boundary vertex to the midpoint, off the host), else permit.
 */
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from '../HalfEdgeMesh';
import type { TopologyEdit, EditAnalysis } from '../FaceKindInvariantPolicy';
import { hasRails } from '../FaceSurface';
import { TOLERANCES } from '../../math/KernelTolerances';
import { edgeOf, edgeStoresRadialRing } from '../RadialRingCore';
import { say, sentences } from '../../messages/say';

/** Every loop head of `face` (outer, then inner). */
function loopHeads(face: Face): HalfEdge[] {
    return face.outerLoop ? [face.outerLoop, ...face.innerLoops] : [...face.innerLoops];
}

/** Does `pred` hold for any half-edge on any of `face`'s loops? Bounded
 * walk. */
function someBoundaryHalfEdge(
    face: Face,
    mesh: HalfEdgeMesh,
    pred: (h: HalfEdge) => boolean,
): boolean {
    const cap = mesh.halfEdges.size + 1;
    for (const head of loopHeads(face)) {
        let h: HalfEdge = head;
        let steps = 0;
        do {
            if (pred(h)) return true;
            if (!h.next || ++steps > cap) break;
            h = h.next;
        } while (h !== head);
    }
    return false;
}

function vertexOnPatch(face: Face, v: Vertex, mesh: HalfEdgeMesh): boolean {
    return someBoundaryHalfEdge(face, mesh, (h) => h.vertex === v);
}

function edgeOnPatch(face: Face, e: HalfEdge, mesh: HalfEdgeMesh): boolean {
    // The same edge, by any half of any use (ADR-110 phase 2).
    const key = edgeOf(e);
    return someBoundaryHalfEdge(face, mesh, (h) => edgeOf(h) === key);
}

const ZERO = TOLERANCES.zeroVectorLength;

function permit(explanation: string): EditAnalysis {
    return { resultKind: 'host-patch', brokenInvariants: [], permitted: 'permit', userExplanation: explanation };
}

function rejectLift(detail: string, magnitude?: number): EditAnalysis {
    return {
        resultKind: 'host-patch',
        brokenInvariants: [{
            invariant: 'host-surface-incidence',
            severity: 'error',
            ...(magnitude !== undefined ? { magnitude } : {}),
            detail,
        }],
        permitted: 'reject',
        userExplanation: sentences(say('face-kind.pane-lift')),
    };
}

function analyzeMerge(face: Face, edge: HalfEdge): EditAnalysis {
    if (face.surface.kind !== 'host-patch') return permit(/* internal */ 'Host-patch policy invoked on another kind; permitted as a defensive default.');
    // ADR-110 Q3 — an edge another face stands on holds it.
    if (edgeStoresRadialRing(edge)) {
        return { resultKind: face.surface.kind, brokenInvariants: [], permitted: 'reject', userExplanation: sentences(say('face-kind.merge-held')) };
    }
    const other = edge.face === face ? edge.twin?.face : edge.face;
    if (!other) return permit(/* internal */ 'No face across the edge; nothing to merge into.');
    if (other.id === face.surface.hostFaceId && hasRails(other.surface)) {
        return {
            resultKind: other.surface.kind,
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Merging a pane back into its wall heals the opening; the wall keeps its own surface.',
        };
    }
    if (
        other.surface.kind === 'host-patch' &&
        other.surface.hostFaceId === face.surface.hostFaceId &&
        other.surface.offset === face.surface.offset
    ) {
        return permit(/* internal */ 'Both patches lie on the same wall; the merged face is still a patch on it.');
    }
    return {
        resultKind: 'host-patch',
        brokenInvariants: [{
            invariant: 'host-surface-incidence',
            severity: 'error',
            detail: /* internal */ 'The neighbor lies on a different surface; the merged face would straddle two surfaces.',
        }],
        permitted: 'reject',
        userExplanation: sentences(say('face-kind.pane-merge')),
    };
}

/**
 * The analysis behind the registry's `host-patch` entry
 * (`HostPatchCore.HOST_PATCH_POLICY`), loaded lazily with the rest of the
 * host-patch implementation.
 * @internal
 */
export function analyzeHostPatchEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
    switch (edit.kind) {
        case 'translate-vertex':
            if (!vertexOnPatch(face, edit.vertex, mesh)) {
                return permit(/* internal */ 'Vertex is not on this pane; the pane is unaffected.');
            }
            if (edit.delta.length() <= ZERO) return permit(/* internal */ 'Zero move; the pane stays on its wall.');
            return rejectLift(/* internal */ 'A pane vertex is pinned to its wall at the (u, v) its trims name.', edit.delta.length());
        case 'translate-edge':
            if (!edgeOnPatch(face, edit.edge, mesh)) {
                return permit(/* internal */ 'Edge is not on this pane; the pane is unaffected.');
            }
            if (edit.delta.length() <= ZERO) return permit(/* internal */ 'Zero move; the pane stays on its wall.');
            return rejectLift(/* internal */ 'A pane edge lies on its wall; translating it lifts it off.', edit.delta.length());
        case 'translate-face':
            if (edit.delta.length() <= ZERO) return permit(/* internal */ 'Zero move; the pane stays on its wall.');
            return rejectLift(/* internal */ 'Translating a pane alone lifts it off its wall.', edit.delta.length());
        case 'rotate-face':
            if (Math.abs(edit.angle) <= ZERO) return permit(/* internal */ 'Zero rotation; the pane stays on its wall.');
            return rejectLift(/* internal */ 'Rotating a pane alone lifts it off its wall.', Math.abs(edit.angle));
        case 'split-face-by-loop':
            return permit(/* internal */ 'A nested opening or decal names the same wall; both faces stay patches on it.');
        case 'split-face-by-edge':
            return {
                resultKind: 'host-patch',
                brokenInvariants: [{
                    invariant: 'boundary-edge-curve-consistency',
                    severity: 'warning',
                    detail: /* internal */ 'The new edge is straight; unless it is a ruling of the wall it must be re-tagged as a surface trim.',
                }],
                permitted: 'confirm',
                userExplanation: sentences(say('face-kind.pane-split')),
            };
        case 'merge-faces-across-edge':
            return analyzeMerge(face, edit.edge);
        case 'delete-edge':
            return permit(/* internal */ 'Deleting an edge retracts or heals the pane; the validator re-checks it on the result.');
        case 'collapse-edge':
            if (!edgeOnPatch(face, edit.edge, mesh)) return permit(/* internal */ 'Edge is not on this pane; the pane is unaffected.');
            return rejectLift(/* internal */ 'Collapsing a pane edge moves its vertices to the midpoint, off the wall.');
        default: {
            const exhaustive: never = edit;
            void exhaustive;
            return permit(/* internal */ 'Unknown edit; permitted as a defensive default.');
        }
    }
}
