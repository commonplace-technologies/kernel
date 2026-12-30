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
    /**
     * Internal text behind a refusal, for bug reports (the verb result's
     * `cause`); never shown on the footer.
     */
    cause?: string;
    /** For `too-far`: every amount the step can stop at, nearest first, signed as its distance (`VerbError.stops`). */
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
