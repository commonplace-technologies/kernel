/**
 * English sentences for the verbs that change what is drawn: Transform,
 * Lay Out Net, Patch Fill, Fillet, Mark Crease and Fit Courses.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * Transform, Lay Out Net, Patch Fill and Fillet's English entries.
 * @internal
 */
export const EDIT_EN = {
    'nothing-to-transform': {
        message: 'Nothing is selected to transform.',
    },
    'unknown-entity': {
        message: 'There is no vertex, edge or face {$id} in the model.',
        params: { id: 'id' },
    },
    'transformEntities/invalid-operands': {
        message: 'The matrix has a coordinate that is not a finite number.',
    },
    'not-affine': {
        message: 'The matrix is not affine: its last row is not 0 0 0 1.',
    },
    reflects: {
        message: 'The matrix reflects the selection, which would turn its faces over.',
        detail: 'Transform does not mirror.',
    },
    'degenerate-matrix': {
        message: '.input {$why :string} .match $why direction {{The matrix flattens the selection along one direction.}} * {{The matrix flattens the selection: its determinant is about zero.}}',
        note: 'why: direction (one direction flattened) or volume.',
        params: { why: 'text' },
    },
    'transformEntities/too-far': {
        message: '.input {$why :string} .match $why scale {{The matrix scales by more than {$factor :number}.}} * {{A vertex would move more than {$limit :distance}.}}',
        note: 'why: scale (the matrix scales too much) or move. factor: the largest scale allowed. limit: the farthest move allowed.',
        params: { why: 'text', factor: 'number', limit: 'distance' },
    },
    'would-stretch': {
        message: '.input {$why :string} .match $why circle {{A circle drawn on this wall would not fit on the scaled wall.}} * {{This scale would flatten a circle or arc of the selection.}}',
        detail: '.input {$why :string} .match $why circle {{Scale the wall evenly, or erase the circle first.}} * {{Scale it along another direction, or leave it out of the selection.}}',
        note: 'why: circle (a circle drawn on a wall) or curve.',
        params: { why: 'text' },
    },
    'transformEntities/no-change': {
        message: 'The matrix moves nothing.',
    },
    'layOutNet/not-one-net': {
        message: 'These faces do not unfold into one net.',
        detail: 'They must join across edges and lie flat without overlapping.',
    },
    'layOutNet/not-flat': {
        message: 'One of these faces is curved. Lay Out Net lays out flat faces.',
    },
    'layOutNet/has-holes': {
        message: 'One of these faces has a hole. Lay Out Net lays out faces without holes.',
    },
    'layOutNet/curved-edge': {
        message: 'One of these faces has a curved edge. Lay Out Net lays out straight-edged faces.',
    },
    'layOutNet/refused-face': {
        message: 'Face {$face} cannot be unfolded.',
        params: { face: 'id' },
    },
    'layOutNet/hem-mold-line': {
        message: 'A closed hem has no mold line.',
        detail: 'Draw the part as a sheet and fold it.',
    },
    'layOutNet/curved-fold': {
        message: 'A fold here is not between straight edges, so it has no straight mold line to measure from.',
    },
    'layOutNet/corner-relief': {
        message: 'At this thickness, two folds that meet at a corner no longer meet on the net: a bent part needs a relief cut there.',
        detail: 'Lay out faces whose folds do not share a corner.',
    },
    'layOutNet/cannot-build': {
        message: 'The net could not be drawn as faces.',
    },
    'seam-gap': {
        message: 'The net\'s seams do not meet when folded: edges {$first} and {$second} are {$gap :distance} apart.',
        detail: '.input {$more :number} .match $more 0 {{}} 1 {{One more seam does not meet.}} * {{{$more} more seams do not meet.}}',
        note: 'first, second: the two edges of the first open seam. gap: how far apart they are. more: how many other seams are open.',
        params: { first: 'id', second: 'id', gap: 'distance', more: 'number' },
    },
    'not-closed': {
        message: '.input {$count :number} .match $count 1 {{The net folds, but one of its edges has no seam to join, so it does not close.}} * {{The net folds, but {$count} of its edges have no seam to join, so it does not close.}}',
        note: 'count: how many edges have no seam.',
        params: { count: 'number' },
    },
    'foldUpNet/locked': {
        message: 'The net stopped short of its angles: its creases lock.',
    },
    'foldUpNet/contact': {
        message: 'The net stopped short of its angles: folding on would pass it through itself or the model.',
    },
    'not-a-frame': {
        message: 'Give an edge of an opening with four sides.',
    },
    'not-a-frame#edges': {
        message: 'The four edges are not the whole open boundary of one opening.',
    },
    'unsupported-side': {
        message: 'A side of this frame is a curve the fill does not take.',
    },
    'arc-too-wide': {
        message: 'An arc side turns a half-turn or more.',
    },
    'corners-do-not-meet': {
        message: 'The four sides do not meet at their corners.',
    },
    'weight-not-positive': {
        message: 'This frame is too deep for one patch, even divided in two.',
        detail: 'Draw edges across it and fill each part.',
    },
    'not-divisible': {
        message: 'This frame fills as one patch, so there is nothing to divide.',
    },
    'no-nudge': {
        message: 'This frame is not close to a frame that builds better.',
    },
    'fillet/unknown-edge': {
        message: 'Fillet needs two edges.',
    },
    'fillet/not-a-line': {
        message: 'Fillet rounds the corner of two straight edges.',
    },
    'fillet/same-edge': {
        message: 'Fillet needs two different edges.',
    },
    'fillet/invalid-operands': {
        message: 'Fillet needs a radius.',
    },
    'fillet/invalid-geometry': {
        message: 'A fillet of this radius does not fit this corner.',
    },
    'not-a-crease': {
        message: 'None of these edges has a face on each side, so none is a crease.',
    },
    'nothing-to-mark': {
        message: 'Every one of these creases is already marked that way.',
    },
    'not-flexible#reshape': {
        message: 'A folded sheet is reshaped with stiff panels, so reshape takes no allowedStrain.',
    },
    'course-fit.stock#bend': {
        message: 'Course {$course :integer} bends to a radius of {$radius :distance}, tighter than the {$required :distance} that {$stock} takes there.',
        note: 'course: the course\'s number, counted from 1. stock: the sheet stock\'s name, from the material library.',
        params: { course: 'number', radius: 'distance', required: 'distance', stock: 'text' },
    },
    'course-fit.stock#unread': {
        message: 'The bend of course {$course :integer} could not be read.',
        params: { course: 'number' },
    },
    'invalid-radius': {
        message: 'A radius of {$radius :distance} rounds nothing.',
        params: { radius: 'distance' },
    },
    'imprint/same-face': {
        message: 'Imprint needs two different faces.',
    },
    'imprint/cannot-build': {
        message: 'These two faces could not be cut.',
    },
    'degenerate-patch': {
        message: 'The four corner controls are at one point, so the patch has no area.',
    },
    'cannot-build#patch': {
        message: 'A patch cannot be made from these controls and weights.',
    },
    'same-operand': {
        message: 'A Boolean needs two different solids.',
    },
    'not-rigid': {
        message: 'Move takes a rotation and a translation only.',
    },
    'unknown-body': {
        message: 'There is no body {$id} in the model.',
        params: { id: 'id' },
    },
    'shared-edge#mirror': {
        message: 'An edge of these bodies is shared by three or more faces, so they cannot be turned over.',
    },
    'same-operand#insert': {
        message: 'A model cannot be inserted into itself.',
        detail: 'Insert a copy of it: extract or clone it first.',
    },
    'not-rigid#insert': {
        message: 'Insert takes a rotation and a translation only.',
    },
    'degenerate-rail': {
        message: '.input {$rail :string} .match $rail first {{The first rail\'s two ends are the same point.}} second {{The second rail\'s two ends are the same point.}} * {{The rail\'s two ends are the same point.}}',
        note: 'rail: first or second (Developable Brush\'s two rails), or the one rail of Make Developable.',
        params: { rail: 'text' },
    },
    'degenerate-ruling': {
        message: 'The rulings of this family do not make a surface: they are degenerate.',
    },
    'merge.not-developable': {
        message: '.input {$count :number} .match $count 1 {{The merged face is not developable.}} * {{{$count} of the merged faces are not developable.}}',
        note: 'A notice. count: how many merged faces are not developable.',
        params: { count: 'number' },
    },
    'skin/same-edge': {
        message: 'The two rails are the same edge. Pick two different edges.',
    },
    'erase/unknown-entity': {
        message: '.input {$more :number} .match $more 0 {{No vertex, edge or face has the id {$id}.}} 1 {{No vertex, edge or face has the id {$id}, and one more id names nothing.}} * {{No vertex, edge or face has the id {$id}, and {$more} more ids name nothing.}}',
        note: 'id: the first unknown id. more: how many other ids are unknown.',
        params: { id: 'id', more: 'number' },
    },
} as const satisfies MessageCatalog;
