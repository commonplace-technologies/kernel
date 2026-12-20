/**
 * What a core verb tells the person, returned instead of written to the
 * store (ADR-065 amendment 2026-10-18). The app routes
 * each notice to the footer or a toast; a headless caller reads them.
 *
 * - `status`: a plain line about what happened (kept, named).
 * - `warning`: the verb committed, but something was not done or was
 *   declined; the person can retry differently.
 * - `error`: a failure that is not the person's doing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbNotice {
    /** How much the notice matters: `status`, `warning` or `error`, as above. */
    readonly level: 'status' | 'warning' | 'error';
    /** Stable tag, e.g. `imprint.no-crossing` or `selfCrossing.touch`. */
    readonly code: string;
    /** The notice, in one plain sentence a host may show. */
    readonly message: string;
}

/**
 * Where a verb's notices go while it runs.
 * @internal
 */
export type VerbNoticeSink = (notice: VerbNotice) => void;
