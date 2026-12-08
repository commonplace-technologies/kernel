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
    {
        signature: 'push/suspect-refusal:offset.invalid-result: That offset was undone: the result w',
        note: 'soak find, November 2026: a push beside a revolve and a box, after a push in, refuses offset.invalid-result (the push built a result its own check rejected). '
            + 'Re-pinned 2026-11-24 without a Skin step: the old sequence\'s skin is refused now.',
        steps: [
            { op: 'cylinder', root: true, at: [0, 2, 5], radius: 6, height: 6, axis: 1, wedge: 1, jitter: 0 },
            { op: 'box', root: true, at: [1, 5, 0], size: [3, 2, 5], turn: 1, jitter: 3 },
            { op: 'revolve', inner: 3, width: 6, height: 5, degrees: 270, circle: false },
            { op: 'box', root: true, at: [5, 4, 3], size: [2, 1, 2], turn: 2, jitter: 0 },
            { op: 'push', face: 165, steps: -2, reach: 1 },
            { op: 'push', face: 1, steps: 2, reach: 2 },
        ],
    },
    // Paper launch check item 20 (2026-11-28): a verb made a face that is not paper and did not warn.
];
