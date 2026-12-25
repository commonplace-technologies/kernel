/**
 * English sentences for an Offset push that a commit refuses after its
 * plan: a face too small or degenerate, a part still loading, a curved
 * face that cannot go where it was pushed, a frame inset that would
 * cross itself, and the reasons a curved face's own push gives.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The push commit's English entries.
 * @internal
 */
export const PUSH_EN = {
    // The face pushed.
    'zero-distance#offset': { message: 'Offset needs a distance other than zero.' },
    'degenerate-face#corners': { message: 'That face has too few corners to offset.' },
    'degenerate-face#neighbor': { message: 'A face beside this one has no area, so the push cannot tell how it meets it.' },

    // A part of the push that has not loaded, or is not in this build.
    'loading#rail-sweep': { message: 'That push is still loading.', detail: 'Try the offset again in a moment.' },
    'loading#composer': { message: 'The solid engine is still loading.', detail: 'Try the offset again in a moment.' },
    'not-in-build#drill': {
        message: '.input {$wall :string} .match $wall trimmed {{That circle cannot be pushed through a trimmed curved wall in this build.}} * {{That window cannot be pushed through a curved wall in this build.}}',
        note: 'wall: trimmed, or any other curved wall.',
        params: { wall: 'text' },
    },
    'not-in-build#rail-sweep': { message: 'That curved face cannot be offset that far in this build.', detail: 'Try a smaller distance.' },

    // The push could not be built.
    'cannot-build#sweep': { message: 'The offset volume could not be built.', detail: 'Try a different distance.' },
    'cannot-build#composer': { message: 'The offset could not be cut into the solid.', detail: 'Try again, or use a different distance.' },
    'cannot-build#sides-follow': { message: 'The sides of that push cannot follow the faces beside it.', detail: 'Push straight instead, or try a different distance.' },
    'removes-solid': {
        message: 'That push is too small to make cleanly: it would bend a flat face beside this one out of its plane.',
        detail: 'Try a larger distance.',
    },
    'meets-wall#fuse': {
        message: '.input {$beside :string} .match $beside wall {{That push would lay a wall on the wall beside it, and the two cannot be joined exactly on this part.}} through {{That push would carry the face through the part, and the two cannot be joined exactly on this part.}} * {{That push would lay a wall on the face beside it, and the two cannot be joined exactly on this part.}}',
        detail: 'Try a shorter distance.',
        note: 'beside: wall, through (the face would pass through the part), or face.',
        params: { beside: 'text' },
    },
    'cannot-build#sub-region': {
        message: '.input {$what :string} .match $what circle {{That circle could not be pushed back.}} * {{That inset could not be pushed.}}',
        detail: 'Try a smaller distance.',
        note: 'what: circle, or inset.',
        params: { what: 'text' },
    },
    'cannot-build#through-cut': { message: 'That circle could not be cut through the wall.' },

    // Curved faces.
    'curved-pull-unsupported#open-surface': { message: 'That curved face is on an open surface, so there is no solid behind it to push into.' },
    'curved-pull-unsupported#ends-not-square': {
        message: 'This curved wall cannot be pulled out where its ends are not square to it.',
        detail: 'Try pushing it in.',
    },
    'curved-pull-unsupported#cone-tip': {
        message: 'The tip of a cone cannot be pulled out that far on its own.',
        detail: 'Push it in, or select the whole solid to offset all of it.',
    },
    'through-unsupported': {
        message: 'This curved face cannot be pushed through what it stands on.',
        detail: 'Try a distance less than the thickness.',
    },
    'cannot-build#rail-offset': { message: 'That curved face could not be offset.', detail: 'Try a smaller distance.' },
    'cannot-build#rail-sweep': { message: 'That curved face could not be offset that far.', detail: 'Try a smaller distance.' },
    'cannot-build#patch-push': { message: 'That curved face cannot be pushed there.' },

    // Why a curved face's own push refused (the detail behind a refused patch push).
    'curved-push.zero-distance': { message: 'The distance is zero.' },
    'curved-push.not-sphere-or-torus': { message: 'The face is not one piece of a sphere or torus.' },
    'curved-push.past-center': { message: 'The push reaches the center of the curved face.' },
    'curved-push.across-axis': { message: 'The push would carry the face across the axis it was turned about.' },
    'curved-push.wall-across': { message: 'A side wall would lie across the face beside it.' },
    'curved-push.edge-not-circle': { message: 'An edge of the face is not a circle.' },
    'curved-push.corner-no-normal': { message: 'A corner of the face has no normal.' },
    'curved-push.not-freeform': { message: 'The face is not a freeform face.' },
    'curved-push.folds-back': { message: 'The face folds back over itself along the push.' },
    'curved-push.has-holes': { message: 'The face has holes.' },
    'curved-push.edge-cannot-move': { message: 'An edge of the face cannot be moved with it.' },
    'curved-push.surface-cannot-move': { message: 'The surface of the face cannot be moved.' },

    // Voids.
    'through-void-wall': {
        message: ".input {$through :string} .match $through outline {{That push changes the outline of a void's wall, which is not supported.}} * {{Offsetting through a void's opposite wall is not supported.}}",
        detail: 'Resize the void instead.',
        note: 'through: outline (the push changes a void wall\'s outline), or the opposite wall.',
        params: { through: 'text' },
    },

    // Frame inset and outset.
    'zero-distance#frame-inset': { message: 'Frame inset needs a distance other than zero.' },
    'unknown-face#inset-failed': { message: 'Frame inset could not be applied to this face.' },
    'unknown-face#inset-gone': { message: 'Frame inset was canceled: the face is no longer there.' },
    'too-far#frame': {
        message: '.input {$case :string} .match $case inset-crosses {{Frame inset of {$distance :distance} would make the face cross itself.}} inset-opening {{Frame inset of {$distance :distance} would cross an opening in the face.}} outset-crosses {{Frame outset of {$distance :distance} would make the face cross itself.}} * {{Frame outset of {$distance :distance} would cross an opening in the face.}}',
        detail: 'The most this face allows is about {$safe :distance}.',
        note: 'case: inset or outset, then crosses (the face would cross itself) or opening (the ring would cross an opening in the face).',
        params: { case: 'text', distance: 'distance', safe: 'distance' },
    },
    'too-far#frame-none': {
        message: '.input {$verb :string} .match $verb outset {{This face cannot be frame-outset at all without crossing itself.}} * {{This face cannot be frame-inset at all without crossing itself.}}',
        note: 'verb: inset or outset.',
        params: { verb: 'text' },
    },
    'outset-off-face': {
        message: 'Frame outset grows a face only across a larger flat face around it: here the ring would stick out past the edge of the solid as a sheet of no thickness.',
        detail: 'Push or pull the face instead.',
    },
    'outset-off-face#blocked': {
        message: 'Frame outset builds its ring inside one flat face around the face, or in open space: here the face is bordered by several faces, or the ring would cross an edge.',
        detail: 'Push or pull the face instead.',
    },
    'cannot-build#frame': {
        message: 'That frame inset was undone: the result was not valid geometry.',
        detail: 'Try a smaller distance.',
    },
} as const satisfies MessageCatalog;
