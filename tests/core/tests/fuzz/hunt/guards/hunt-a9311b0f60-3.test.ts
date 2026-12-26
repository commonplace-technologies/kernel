// Guard for fuzz hunt bucket a9311b0f60, third case (hunt run 99, verbs/frame).
// A push and unite left an arc whose basis was a few ulps past orthonormal, just outside the
// band a load leaves alone: the load repaired it, so the journal's snapshot and the mesh read
// back from it differed. A save now writes the basis as a load reads it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: a9311b0f60 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: true, at: [6, 4, 5], radius: 1, height: 3, axis: 1, wedge: 0, jitter: 0 },
        { op: 'box', root: false, at: [6, 0, 3], size: [2, 6, 5], turn: 1, jitter: 1 },
        { op: 'combine', kind: 'subtract', a: 0, b: 0 },
        { op: 'push', face: 384, steps: -1, reach: 0 },
        { op: 'combine', kind: 'unite', a: 0, b: 0 },
        { op: 'push', face: 20, steps: 2, reach: 3 },
    ],
};

it('hunt bucket a9311b0f60 (run-99 case): push threw', async () => {
    await expectCleanReplay('verbs/frame', 'a9311b0f60', CASE);
}, 120_000);
