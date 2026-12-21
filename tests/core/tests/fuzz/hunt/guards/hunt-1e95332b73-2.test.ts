// Guard for fuzz hunt bucket 1e95332b73 (second cause), from the hunt's reopen comment.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 1e95332b73 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [4, 4, 1], size: [3, 3, 1], turn: 1, jitter: 0 },
        { op: 'cylinder', root: false, at: [6, 3, 1], radius: 3, height: 5, axis: 2, wedge: 3, jitter: 0 },
        { op: 'combine', kind: 'unite', a: 0, b: 0 },
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'push', face: 310, steps: -1, reach: 1 },
    ],
};

it('hunt bucket 1e95332b73: push volume: push gained volume (second cause)', async () => {
    await expectCleanReplay('verbs/random', '1e95332b73', CASE);
}, 120_000);
