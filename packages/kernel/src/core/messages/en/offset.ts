/**
 * English sentences for Offset: walls, moves and pushes of faces, and
 * the edge-chain offset. A `#short` entry is the few words that fit the
 * host's status slot; the entry without it is the full sentence behind
 * them.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * Offset's English entries.
 * @internal
 */
export const OFFSET_EN = {
    // A wall (offsetFaceSet) refused.
    'wall.failed#short': { message: 'The wall could not be built.' },
    'wall.failed': { message: 'The wall could not be built from these faces.' },
    'wall.too-thick#short': {
        message: '.input {$limit :number} .match $limit 0 {{Too thick.}} * {{Too thick: under {$limit :distance}.}}',
        note: 'limit: the thickest wall that fits, or 0 when it is not known.',
        params: { limit: 'distance' },
    },
    'wall.too-thick': {
        message: '.input {$limit :number} .match $limit 0 {{That wall is too thick for these faces.}} * {{That wall is too thick for these faces: it must be under {$limit :distance} on this side.}}',
        note: 'limit: the thickest wall that fits, or 0 when it is not known.',
        params: { limit: 'distance' },
    },
    'wall.curved#short': { message: 'A curved face cannot follow.' },
    'wall.curved': {
        message: 'Another kind of curved face is selected or touches the selection, or a curved face would have to change shape to keep one thickness.',
        detail: 'A wall can be made from flat faces, cylinders, cones, spheres and tori, from a whole sheet of twisted faces that faces one way, and from a curved paper sheet, in one piece or several joined smoothly. A sphere or torus keeps one thickness only where it meets its neighbors smoothly.',
    },
    'wall.full-circle#short': { message: 'A full circle is in the way.' },
    'wall.full-circle': {
        message: 'This selection would leave a wall ending on a full circle in a way that cannot be built.',
        detail: 'Select the whole solid, or leave out the face beyond that circle.',
    },
    'wall.open-neighbor#short': { message: 'Select the whole surface.' },
    'wall.open-neighbor': { message: 'Part of an open surface cannot be given a wall on its own.', detail: 'Select the whole surface.' },
    'wall.neighbor-overlap#short': { message: 'A face beside it is in the way.' },
    'wall.neighbor-overlap': {
        message: 'The wall would run into a face beside the selection, and that face cannot be cut to fit it.',
        detail: 'Give the wall the other way, or select that face too.',
    },
    'wall.pinched#short': { message: 'Faces meet only at a corner.' },
    'wall.pinched': {
        message: 'The selected faces touch only at a corner, so a wall would pinch there.',
        detail: 'Select faces that share an edge.',
    },
    'wall.loose-edge#short': { message: 'A loose edge is attached.' },
    'wall.loose-edge': { message: 'A loose edge is attached to a corner of the selection.', detail: 'Remove it, or leave that face out.' },
    'wall.crowded-corner#short': { message: 'Too many faces at a corner.' },
    'wall.crowded-corner': { message: 'More than three faces meet at a corner of the selection, and they cannot keep one corner at this thickness.' },
    'wall.no-thickness#short': { message: 'The wall needs a thickness.' },
    'wall.no-thickness': { message: 'The wall needs a thickness other than zero.' },
    'wall.refused#short': { message: 'These faces cannot take a wall.' },
    'wall.refused': { message: 'These faces cannot be given a wall.' },
    'wall.loading#short': { message: 'Still loading.' },
    'wall.loading': { message: 'The curved-surface offset is still loading.', detail: 'Try again in a moment.' },
    // Faces moved in place (planPlaneMove) refused.
    'move.failed#short': { message: 'The faces could not be moved.' },
    'move.failed': { message: 'These faces could not be moved.' },
    'move.too-far#short': {
        message: '.input {$limit :number} .match $limit 0 {{Too far.}} * {{Too far: under {$limit :distance}.}}',
        note: 'limit: the farthest move that fits, or 0 when it is not known.',
        params: { limit: 'distance' },
    },
    'move.runs-into': {
        message: '.input {$limit :number} .match $limit 0 {{At that distance the faces would run into another part of the solid.}} * {{At that distance the faces would run into another part of the solid: the move must be under {$limit :distance} this way.}}',
        note: 'limit: the farthest move that fits, or 0 when it is not known.',
        params: { limit: 'distance' },
    },
    'move.edge-collapses': {
        message: '.input {$limit :number} .match $limit 0 {{At that distance an edge beside the faces would shrink to nothing.}} * {{At that distance an edge beside the faces would shrink to nothing: the move must be under {$limit :distance} this way.}}',
        note: 'limit: the farthest move that fits, or 0 when it is not known.',
        params: { limit: 'distance' },
    },
    'move.curved': {
        message: 'Another kind of curved face is involved, or a curved face beside the move would have to change shape.',
        detail: 'Faces can be moved together when they and their neighbors are flat, cylinders, cones, spheres or tori. A sphere or torus follows only where it meets its neighbors smoothly.',
    },
    'move.coplanar#short': { message: 'A neighbor lies in the same plane.' },
    'move.coplanar': {
        message: 'A face beside the selection lies in the plane of a selected face, so moving one would need a new face between them.',
        detail: 'Select it too, or keep the wall Offset makes by default.',
    },
    'move.crowded-corner': { message: 'More than three faces meet at a corner of the selection, and they cannot keep one corner when these move.' },
    'move.refused': { message: 'These faces cannot be moved together.' },
    // A face's offset planned (OffsetPlan) and refused.
    'plan.distance-too-small': {
        message: 'An offset of {$distance :distance} is too small to apply.',
        params: { distance: 'distance' },
    },
    'plan.circle-on-circle': { message: 'A circle carrying another circle cannot be raised or recessed.' },
    'plan.circle-side': { message: 'The side of a raised or recessed circle cannot be offset on its own.', detail: 'Offset its top instead.' },
    'plan.past-center': { message: 'That curved face cannot be pushed in past its center.' },
    'plan.loading': { message: 'This curved face is still loading.', detail: 'Try the offset again in a moment.' },
    'plan.past-curve': { message: 'That is farther than the curve of this wall allows.', detail: 'Try a smaller distance.' },
    'plan.degenerate-face': { message: 'The face has no area, or its corners are in a line.' },
    // A curved wall's offset (TrimmedRailOffset) refused.
    'surface-cannot-offset': {
        message: 'This curved face cannot be offset: pushed along its normals, it is no longer a surface between two rails.',
        detail: 'Cylinder and cone walls can be.',
    },
    'past-center': { message: 'That is deeper than the curve of this wall allows.', detail: 'Try a smaller distance.' },
    'reaches-far-wall': { message: 'That push runs into another face.', detail: 'Try a smaller distance.' },
    'boundary-would-change': { message: 'At that distance the outline of this face would have to change shape.', detail: 'Try a smaller distance.' },
    'boundary-unsupported': { message: 'This curved face has something an offset cannot carry: a raised circle, a circle inside a circle, an opening, or a freeform edge.' },
    // The result checked after a push.
    'self-crossing-solid': {
        message: 'This solid\'s surface passes through or folds onto itself, so it cannot be pushed.',
        detail: 'Repair the model where its faces cross or overlap, and try again.',
    },
    'cannot-build#invalid-result': {
        message: 'That offset was undone, because the result was not a valid solid.',
        detail: 'Try a different distance or direction.',
    },
    // Offset's operands (offsetStep).
    'unknown-vertex': { message: 'There is no vertex {$vertex} in the model.', params: { vertex: 'id' } },
    'cannot-slant': {
        message: 'This face can only be pushed square to itself.',
        detail: 'A face with a curved edge or surface, a sub-region, or a circle on a curved wall cannot be pushed at a slant.',
    },
    'inset-not-flat': { message: 'A frame inset needs a flat face, and this face\'s outline does not lie in one plane.' },
    'offset/invalid-operands': {
        message: '.input {$want :string} .match $want faces {{The {$mode} offset takes one or more faces.}} one-face {{The {$mode} offset takes exactly one face.}} one-element {{The ladder offset takes exactly one vertex or one edge.}} * {{The {$mode} offset takes a {$want}.}}',
        note: 'mode: the offset\'s mode as code writes it (wall, move, inset, ladder…); never translated. want: faces, one-face, one-element, or an operand name as code writes it (distance, vector).',
        params: { mode: 'id', want: 'id' },
    },
    'cannot-build#wall': { message: 'These faces cannot be offset.' },
    'not-a-chain': { message: 'The edges are not one open chain of straight edges and circular arcs lying in one plane.' },
    'cannot-build#chain': { message: 'These edges cannot be offset together.' },
    'nothing-to-offset': { message: 'Give the loose edges or the loose vertices to offset.' },
    'mixed-selection': {
        message: 'Edges are given together with loose points.',
        detail: 'Offset the edges, or the points, or move everything with Move.',
    },
    'edge-between-curved-faces': { message: 'An edge where two curved surfaces meet cannot be offset on its own.' },
    'offset.no-distance#short': {
        message: '.input {$mode :string} .match $mode move {{The move needs a distance.}} * {{The wall needs a thickness.}}',
        params: { mode: 'text' },
    },
    'offset.no-distance': {
        message: '.input {$mode :string} .match $mode move {{The distance is zero.}} * {{The wall needs a thickness other than zero.}}',
        note: 'mode: move (faces moved in place) or wall.',
        params: { mode: 'text' },
    },
    'loading#join': { message: 'That move is still loading.', detail: 'Try the offset again in a moment.' },
    'offset.end-refit#short': {
        message: 'The wall\'s end strays up to {$gap :distance} from the twisted face it meets.',
        params: { gap: 'distance' },
    },
    'offset.end-refit': {
        message: 'Where the wall ends against a twisted face, its end is a twisted face fitted through four corners on that face, so between them it is up to {$gap :distance} off it.',
        detail: 'Every face is exact.',
        params: { gap: 'distance' },
    },
    'offset.thickness-varies#short': {
        message: '.input {$why :string} .match $why refit {{The wall is {$thinnest :distance} to {$thickest :distance} thick across the twisted faces.}} * {{The wall is {$thinnest :distance} to {$thickest :distance} thick where the sheet twists.}}',
        note: 'why: refit (a twisted face of a solid) or sheet.',
        params: { why: 'text', thinnest: 'distance', thickest: 'distance' },
    },
    'offset.thickness-varies': {
        message: '.input {$why :string} .match $why refit {{The far side of a twisted face is fitted again as a twisted face through its corners, each {$distance :distance} from the face, so between them the wall is {$thinnest :distance} to {$thickest :distance} thick, measured square to the face.}} * {{A twisted sheet is thickened by moving its copy {$distance :distance} one way, so measured square to the sheet the wall is {$thickest :distance} at most and {$thinnest :distance} where the sheet leans most.}}',
        detail: 'Every face is exact.',
        note: 'why: refit (a twisted face of a solid) or sheet. distance: how far the copy moved.',
        params: { why: 'text', distance: 'distance', thinnest: 'distance', thickest: 'distance' },
    },
    // An edge chain's offset (EdgeChainOffset, OffsetChain).
    'chain.no-edges': { message: 'A chain needs at least one edge.' },
    'chain.no-length': { message: 'An edge of the chain has no length.' },
    'chain.not-planar': { message: 'The chain does not lie in one plane.' },
    'chain.doubles-back': { message: 'The chain doubles back on itself at a corner.' },
    'chain.no-miter': { message: 'Two edges of the chain are too nearly in line, in opposite directions, to miter.' },
    'chain.arc-off-plane': { message: 'An arc of the chain does not lie in the chain\'s plane.' },
    'chain.arc-off-corners': { message: 'An arc of the chain does not run between its corners.' },
    'chain.arc-full-circle': { message: 'An arc of the chain is a full circle.' },
    'chain.doubled#short': { message: 'The chain doubles back.' },
    'chain.doubled': {
        message: 'The selected edges double back on themselves at a corner, so they have no parallel copy.',
        detail: 'Select edges that turn a corner instead.',
    },
    'chain.refused#short': { message: 'These edges cannot be offset together.' },
    'chain.no-distance#short': { message: 'The offset needs a distance.' },
    'chain.no-distance': { message: 'A parallel copy needs a distance other than zero.' },
    'chain.too-far#short': { message: 'Too far: under {$limit :distance}.', params: { limit: 'distance' } },
    'chain.too-far': {
        message: '.input {$what :string} .match $what arc {{At that distance the arc\'s copy would shrink to nothing: it must be under {$limit :distance} toward its center.}} circle {{At that distance the circle\'s copy would shrink to nothing: it must be under {$limit :distance} toward its center.}} * {{At that distance an edge of the copy would shrink to nothing: it must be under {$limit :distance} on this side.}}',
        note: 'what: arc, circle, or chain (edges copied side by side). limit: the farthest offset that fits.',
        params: { what: 'text', limit: 'distance' },
    },
    'chain.crosses#short': { message: 'The copy would cross the edges.' },
    'chain.crosses': {
        message: 'At that distance the parallel copy would cross the selected edges or itself.',
        detail: 'Use a smaller distance, or select fewer edges.',
    },
    'chain.no-height#short': { message: 'The wall needs a height.' },
    'chain.no-height': { message: 'A wall needs a height other than zero, off the plane of the edges.' },
    'ladder.zero': {
        message: '.input {$what :string} .match $what depth {{There is nothing to offset: the depth is zero.}} * {{There is nothing to offset: the offset is zero.}}',
        note: 'what: depth or offset.',
        params: { what: 'text' },
    },
    'ladder.loading': { message: 'The circle offset is still loading.', detail: 'Try again in a moment.' },
    'ladder.curve-kind': {
        message: 'Only a straight edge, an arc, an ellipse or a cubic Bézier can be offset on its own.',
        detail: 'Offset the face this curve bounds instead.',
    },
    'offset/past-axis#short': { message: 'Too far: at most {$limit :distance}.', params: { limit: 'distance' } },
    'offset/past-axis': {
        message: 'That push would take the round wall past its axis: it can go at most {$limit :distance} this way, which removes what the wall sweeps through.',
        note: 'limit: the rod\'s radius, the farthest push in.',
        params: { limit: 'distance' },
    },
    'offset/hole-past-axis#short': { message: 'Too far: at most {$limit :distance}.', params: { limit: 'distance' } },
    'offset/hole-past-axis': {
        message: 'That push would take the hole\'s wall past its axis: it can go at most {$limit :distance} this way, which fills the hole.',
        note: 'limit: the hole\'s radius, the farthest push out.',
        params: { limit: 'distance' },
    },
    'offset/past-line#short': { message: 'Too far: at most {$limit :distance}.', params: { limit: 'distance' } },
    'offset/past-line': {
        message: 'That push would take the face past where it narrows to nothing: it can go at most {$limit :distance} this way, which removes the face.',
        note: 'limit: the distance at which the sides beside the face meet in a line or a point.',
        params: { limit: 'distance' },
    },
    'offset/past-thread#short': { message: 'Too far: at most {$limit :distance}.', params: { limit: 'distance' } },
    'offset/past-thread': {
        message: '.input {$way :string} .match $way out {{That push would take the side of the thread past the groove: it can go at most {$limit :distance} this way, which fills the groove.}} * {{That push would take the side of the thread past the ridge: it can go at most {$limit :distance} this way, which removes the ridge.}}',
        note: 'limit: the width of the groove, or of the ridge, at its widest; way: out (the groove fills) or in (the ridge goes).',
        params: { limit: 'distance', way: 'text' },
    },
    'offset/too-far#short': {
        message: '.input {$what :string} .match $what through {{Too far: that push would go through the solid.}} * {{Too far: that push would remove the whole solid.}}',
        note: 'what: through (only what stands on the face would be left) or emptied.',
        params: { what: 'text' },
    },
    'offset/too-far': {
        message: '.input {$what :string} .match $what through {{The solid behind the face is thinner than the push, so only what stands on the face would be left.}} * {{The solid behind the face is thinner than the push, so nothing would be left.}}',
        note: 'what: through or emptied.',
        params: { what: 'text' },
    },
    // A single face moved past the solid behind it: refused as its push is, in words of the move.
    'offset/too-far-move#short': {
        message: '.input {$what :string} .match $what through {{Too far: that move would go through the solid.}} * {{Too far: that move would remove the whole solid.}}',
        note: 'what: through (only what stands on the face would be left) or emptied.',
        params: { what: 'text' },
    },
    'offset/too-far-move': {
        message: '.input {$what :string} .match $what through {{The solid behind the face is thinner than the move, so only what stands on the face would be left.}} * {{The solid behind the face is thinner than the move, so nothing would be left.}}',
        note: 'what: through or emptied.',
        params: { what: 'text' },
    },
    // A wall on a sheet of curved paper pieces (OffsetWallDevelopableChain).
    'sheet.unselected#short': { message: 'Joined to unselected faces.' },
    'sheet.unselected': { message: 'A sheet of curved paper pieces takes a wall when the whole sheet is selected.', detail: 'Select every piece of it.' },
    'sheet.not-paper#short': { message: 'A piece is not paper the wall can follow.' },
    'sheet.not-paper': { message: 'Every piece of the sheet must be a curved paper piece, or a flat one between its rails, whose edges run along its rails and rulings. One of these is not.' },
    'sheet.twisted#short': { message: 'A piece is twisted.' },
    'sheet.twisted': { message: 'A piece of the sheet is twisted, not paper: its normal turns along its lines, so it has no exact offset to make a wall of.' },
    'sheet.crease#short': { message: 'Pieces meet at a crease.' },
    'sheet.crease': {
        message: 'Two pieces of the sheet meet at a crease, not smoothly, so their offsets would have to be mitered along it.',
        detail: 'A wall follows pieces that meet smoothly, as Developable Brush builds them.',
    },
    'sheet.cone-point-fold#short': { message: 'The wall would fold at a cone\'s point.' },
    'sheet.cone-point-fold': {
        message: 'On this side of the sheet, a cone piece\'s offset folds over itself next to the point its rulings meet at, at any thickness.',
        detail: 'Make the wall on the other side of the sheet.',
    },
    'sheet.too-thick#short': { message: 'The wall is too thick.' },
    'sheet.too-thick': {
        message: 'The wall is too thick: at {$distance :distance}, its far side would fold over itself where the sheet bends tightest.',
        params: { distance: 'distance' },
    },
    'sheet.piece#short': { message: 'A piece cannot be offset.' },
    'sheet.piece': { message: 'A piece of the sheet cannot be offset exactly.' },
    'sheet.touches#short': { message: 'The sheet touches itself at a corner.' },
    'sheet.touches': { message: 'The sheet meets itself at a corner, so the wall there has no one side to follow.' },
    'sheet.cone-point-inside#short': { message: 'A cone\'s point is inside the sheet.' },
    'sheet.cone-point-inside': { message: 'The point a cone piece\'s rulings meet at is inside the sheet, not on its edge, so its offset would be a ring with no wall to close it.' },
} as const satisfies MessageCatalog;
