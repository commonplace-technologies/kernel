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

    // The choices the dialog offers.
    'face-kind.choice-triangulate': { message: 'Split into flat triangles' },
    'face-kind.choice-ruled': { message: 'Convert to a ruled surface' },
    'face-kind.choice-keep-ruled': { message: 'Keep it as a ruled surface' },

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
