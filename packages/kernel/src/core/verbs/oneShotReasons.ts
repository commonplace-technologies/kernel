/**
 * The sentences the Merge and Grain verbs refuse with. They are the app's footer reasons too (host code
 * re-exports them), so the gesture and a headless call say the same thing.
 * Kept apart from the verbs so the App can name them without loading the
 * verbs (or zod) on first paint.
 * @internal
 */

/** @internal */
export const MERGE_TRIANGLES_REASON = 'Select two or more adjacent triangles to merge them into quads.';
/** @internal */
export const MERGE_PAIR_REASON = 'Select one edge between two triangles.';
/** @internal */
export const FLIP_GRAIN_REASON = 'Select one or more four-sided faces whose four edges are straight.';
/** @internal */
export const PROPAGATE_GRAIN_REASON = 'Select one face.';
/** @internal */
export const PROPAGATE_GRAIN_NOTHING = 'Nothing to flip: the faces around it already follow its grain.';
/** @internal */
export const RATIONALIZE_GRAIN_REASON = 'There are no four-sided ruled faces here.';
/** @internal */
export const RATIONALIZE_GRAIN_NOTHING = 'Nothing to flip: the grain already flows as well as it can.';
