/**
 * The shapes of what an Offset step says when it refuses (moved out of
 * `OffsetCore.ts`, which re-exports them, for its line budget).
 *
 * @module
 */

/**
 * What an Offset step says when it refuses: the tool's notice shape (a
 * short `message` for the footer, the full `detail` behind it when it has
 * one).
 * @internal
 */
export interface OffsetNotice {
    level: 'warning';
    code: string;
    message: string;
    detail?: string;
    /** For `too-far`: the furthest the step can go, signed as its distance (`VerbError.limit`). */
    limit?: number;
    /** For `too-far`: every amount the step can stop at past `limit` too (`VerbError.stops`). */
    stops?: number[];
}

/**
 * A refusal as the footer shows it: a short sentence, and the full one
 * behind it.
 * @internal
 */
export interface OffsetSaid {
    message: string;
    detail: string;
}
