/**
 * English sentences for the dialog that asks before a Move changes a
 * curved face in a way its kind cannot keep (ADR-043): the headline,
 * each face's explanation, the choices it offers, the names of the face
 * kinds, and the refusal a transform verb gives when it has no dialog to
 * ask with. The measurements behind each objection stay in the dialog's
 * details, in English.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The face-kind dialog's English entries.
 * @internal
 */
export const FACE_KINDS_EN = {
    // The headline.
    'face-kind.title': {
        message: '.input {$faces :number} .match $faces 1 {{This move would change a {$kind :term} in a way it cannot keep.}} * {{This move would change {$faces} faces, each a {$kind :term}, in ways they cannot keep.}}',
        note: 'kind: a term.face-kind-* phrase.',
        params: { faces: 'number', kind: 'term' },
    },
    'face-kind.title#mixed': {
        message: 'This move would change {$faces :integer} curved faces in ways their kinds cannot keep.',
        params: { faces: 'number' },
    },

    // Why each face objects.
    'face-kind.bent-flat-face': { message: 'Moving this would bend a flat face out of its plane, and a flat face cannot be bent this way.' },
    'face-kind.off-plane': {
        message: "This move takes a corner {$distance :distance} out of the face's plane, so the face is no longer flat.",
        params: { distance: 'distance' },
    },
    'face-kind.twists': {
        message: '.input {$shape :string} .match $shape cylindrical {{This move twists a cylindrical face so it no longer unrolls flat.}} conical {{This move twists a conical face so it no longer unrolls flat.}} * {{This move twists a face that unrolls flat so it no longer does.}}',
        detail: 'Accept to keep it as a twisted ruled surface.',
        note: 'shape: cylindrical, conical, or another shape that unrolls flat.',
        params: { shape: 'text' },
    },
    'face-kind.drifts': { message: 'This move bends the surface a little away from a shape that unrolls flat. It keeps its kind, but no longer unrolls exactly.' },
    'face-kind.stops-unrolling': {
        message: 'After this move the surface no longer unrolls flat.',
        detail: 'Accept to keep it as a ruled surface that does not unroll.',
    },
    'face-kind.malformed-rails': { message: "This surface's edges are not the curves it is built between, so the move cannot be checked." },
    'face-kind.patch-corners': { message: 'A Bézier patch has four corners, and the outline of this one has more, so moving a point on it cannot keep the patch.' },
    'face-kind.curve-stops': {
        message: 'This move would give the curve this surface is built from a sharp point, and the surface would collapse there.',
        detail: 'Convert it to a ruled surface first.',
    },
    'face-kind.fixed-corner': {
        message: 'This corner is set by the curve the surface is built from, so it cannot be moved on its own.',
        detail: 'Move that curve instead, or convert the face to a ruled surface.',
    },
    'face-kind.pane-lift': {
        message: 'This would lift a pane off the curved wall it lies on.',
        detail: 'Redraw the pane instead of moving its corners.',
    },
    'face-kind.patch-lift': {
        message: 'This would pull a curved face off the surface it lies on.',
        detail: 'Move the whole solid instead.',
    },
    'face-kind.loading': { message: 'The checks for curved faces are still loading. Try again in a moment.' },

    // Why a face objects to an edit that is not a move: a split, a merge,
    // a hole, or deleting an edge.
    'face-kind.edge-off-plane': {
        message: "This move takes an end of the edge {$distance :distance} out of the face's plane, so the face is no longer flat.",
        params: { distance: 'distance' },
    },
    'face-kind.split-off-plane': { message: "An end of the new edge is off the face's plane, so the two halves would not be flat." },
    'face-kind.split-sliver': { message: 'Both ends of this split are on the same curve the surface is built between, so one piece would be a sliver that is not a ruled surface.' },
    'face-kind.split-needs-rulings': { message: 'This split runs from one of the curves the surface is built between to another edge, so each half needs new straight lines across it to stay a ruled surface.' },
    'face-kind.split-keeps-drift': { message: 'This surface already does not quite unroll flat, and both halves of the split would keep that.' },
    'face-kind.split-chord': { message: 'Both halves stay on the curved surface, and the new edge is a straight line across it.' },
    'face-kind.malformed-rails#split': { message: "This surface's edges are not the curves it is built between, so the split cannot be checked." },
    'face-kind.pane-split': { message: 'To split a pane, the new edge must follow the curved wall.' },
    'face-kind.cannot-split': {
        message: 'A {$kind :term} cannot be split.',
        detail: 'Convert it to a ruled surface first.',
        note: 'kind: a term.face-kind-* phrase.',
        params: { kind: 'term' },
    },
    'face-kind.cannot-hole': {
        message: 'A hole cannot be cut in a {$kind :term}.',
        detail: 'Convert it to a ruled surface first.',
        note: 'kind: a term.face-kind-* phrase.',
        params: { kind: 'term' },
    },
    'face-kind.merge-held': { message: 'Another face stands on this edge, so the faces on either side are not merged while it is there.' },
    'face-kind.merge-no-neighbor': { message: 'This edge has a face on one side only, so there is nothing to merge with.' },
    'face-kind.merge-wrong-edge': { message: 'This edge is not on the face, so the faces cannot be merged across it.' },
    'face-kind.merge-degenerate': { message: 'One of these faces has no area, so merging them could make a broken face.' },
    'face-kind.merge-not-coplanar': { message: 'The two faces are not in one plane, so merging them would make a face that is not flat.' },
    'face-kind.merge-across-rail': { message: 'A ruled surface cannot be merged across one of the two curves it is built between.' },
    'face-kind.merge-loses-ruled': { message: 'Merging this ruled surface with a face of another kind would not leave a ruled surface.' },
    'face-kind.merge-odd-edge': { message: 'Merging across this edge would not leave a ruled surface.' },
    'face-kind.merge-other-kind': { message: 'A developable surface cannot be merged with a face of another kind.' },
    'face-kind.merge-drifts': { message: 'This surface already does not quite unroll flat, and the merged face would likely drift further.' },
    'face-kind.pane-merge': { message: 'A pane can only be merged with its own wall or with another pane on the same wall.' },
    'face-kind.cannot-merge': {
        message: 'A {$kind :term} cannot be merged with the face next to it.',
        note: 'kind: a term.face-kind-* phrase.',
        params: { kind: 'term' },
    },
    'face-kind.rail-delete': { message: 'This edge is one of the two curves the surface is built between, so it cannot be deleted.' },
    'face-kind.rail-collapse': { message: 'This edge is one of the two curves the surface is built between, so it cannot be shrunk to a point.' },
    'face-kind.control-edge-move': {
        message: 'The edges of a {$kind :term} follow its control points, so an edge cannot be moved on its own.',
        detail: 'Move its corners one at a time instead.',
        note: 'kind: a term.face-kind-* phrase.',
        params: { kind: 'term' },
    },
    'face-kind.control-edge-delete': {
        message: 'The edges of a {$kind :term} follow its control points, so an edge cannot be deleted.',
        note: 'kind: a term.face-kind-* phrase.',
        params: { kind: 'term' },
    },
    'face-kind.control-edge-collapse': {
        message: 'The edges of a {$kind :term} follow its control points, so an edge cannot be shrunk to a point.',
        note: 'kind: a term.face-kind-* phrase.',
        params: { kind: 'term' },
    },
    'face-kind.curve-edge-move': {
        message: 'The edges of a tangent-developable surface follow the curve it is made from, so an edge cannot be moved on its own.',
        detail: 'Move that curve instead.',
    },
    'face-kind.curve-edge-delete': { message: 'The edges of a tangent-developable surface follow the curve it is made from, so an edge cannot be deleted or shrunk to a point.' },

    // The choices the dialog offers.
    'face-kind.choice-triangulate': { message: 'Split into flat triangles' },
    'face-kind.choice-ruled': { message: 'Convert to a ruled surface' },
    'face-kind.choice-keep-ruled': { message: 'Keep it as a ruled surface' },
    'face-kind.choice-keep-separate': { message: 'Keep the faces separate' },
    'face-kind.choice-merge-ruled': { message: 'Merge them as a ruled surface' },
    'face-kind.choice-new-rulings': { message: 'Split it and refit both halves' },
    'face-kind.choice-ruled-halves': { message: 'Convert both halves to ruled surfaces' },

    // A transform verb, which has no dialog to ask with.
    'face-kind-invariant': {
        message: 'This would change a curved face in a way its kind cannot keep, so it was not done.',
        detail: 'Pass twistCurved to let a curved wall twist into a ruled surface.',
    },

    // The face kinds, as the dialog names them. The Modeler's dialog writes "face" after each.
    'term.face-kind-planar': { message: 'planar' },
    'term.face-kind-ruled': { message: 'ruled surface' },
    'term.face-kind-ruled-chain': { message: 'ruled surface' },
    'term.face-kind-developable-bezier': { message: 'developable surface' },
    'term.face-kind-tangent-developable': { message: 'tangent-developable surface' },
    'term.face-kind-rational-bezier-bicubic-patch': { message: 'Bézier patch' },
    'term.face-kind-nurbs-surface-bicubic': { message: 'NURBS surface' },
    'term.face-kind-host-patch': { message: 'patch on a curved wall' },
    'term.face-kind-trimmed-rail': { message: 'trimmed curved surface' },
    'term.face-kind-trimmed-patch': { message: 'trimmed freeform surface' },
} as const satisfies MessageCatalog;
