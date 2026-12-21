/**
 * Failure classes the verb fuzzer has found and whose fix has not landed,
 * each with its minimal sequence. The PR property tolerates a pinned
 * class; `verbSoak.test.ts` runs each pin as an `it.fails`, so a pin whose
 * sequence stops failing turns the suite red: delete it then.
 * @internal
 */
import type { VerbStep } from './VerbFuzzer';

/** @internal */
export interface KnownVerbBug {
    /** A prefix of the failure's signature (`<op>/<kind>:<message>`). */
    signature: string;
    /** The issue or thread that owns it, and a line on the cause. */
    note: string;
    /** The minimal sequence that shows it. */
    steps: VerbStep[];
}

/** @internal */
export const KNOWN_VERB_BUGS: KnownVerbBug[] = [
    // Paper launch check item 20 (2026-11-28): a verb made a face that is not paper and did not warn.
];
