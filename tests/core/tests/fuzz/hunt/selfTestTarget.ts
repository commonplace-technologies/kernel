/**
 * A target that fails on purpose, in two buckets, so the hunt's pipeline
 * (bucket, shrink, triage, guard) can be checked end to end without a live
 * kernel bug. Registered only when `FUZZ_HUNT_SELFTEST=1`
 * (`npm run fuzz:hunt:selftest`).
 */
import * as fc from 'fast-check';
import type { HuntTarget } from './HuntTarget';

/**
 * A self-test case: steps that push and turn.
 * @internal
 */
export interface SelfTestCase {
    steps: { op: 'push' | 'turn' | 'noise'; by: number }[];
}

/**
 * Fails with an invalid-mesh message when a push of more than 2 is
 * followed by a nonzero turn, and throws from a named function when a
 * push is negative.
 * @internal
 */
export const SELF_TEST_TARGET: HuntTarget<SelfTestCase> = {
    name: 'selftest',
    arbitrary: () => fc.record({
        steps: fc.array(fc.record({
            op: fc.constantFrom('push' as const, 'turn' as const, 'noise' as const),
            by: fc.double({ min: -10, max: 10, noNaN: true }),
        }), { maxLength: 12 }),
    }),
    run: (c) => {
        let pushed = false;
        for (let i = 0; i < c.steps.length; i++) {
            const s = c.steps[i];
            if (s.op === 'push' && s.by < -9) {
                return { kind: 'apply-threw', step: i, op: 'push', errors: [`push by ${s.by}: negative depth`], severity: 'crash' };
            }
            if (s.op === 'push' && s.by > 2) pushed = true;
            if (s.op === 'turn' && pushed && s.by !== 0) {
                return { kind: 'invariant-violation', step: i, op: 'turn', errors: [`Face 1a2b3c4d_${i}: turned past a push (${s.by})`], severity: 'invalid' };
            }
        }
        return null;
    },
};
