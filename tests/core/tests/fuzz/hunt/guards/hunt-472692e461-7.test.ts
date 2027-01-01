// Guard for fuzz hunt bucket 472692e461, seventh case (hunt run 115, verbs/frame).
// A slanted face beside a cylinder's wall pushed out by 2.5e-6: the strip wall along the ellipse
// where they meet carries the curve rigidly, while one corner slid along the wall beside it and
// missed the carried curve's end by 1.2e-7. The paper reading took that corner as a ruling's end
// and read the strip as twisted. It now also reads the curves between the corners.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 472692e461 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [1, 0, 1], size: [6, 1, 1], turn: 1, jitter: 0 },
        { op: 'cylinder', root: false, at: [6, 2, 3], radius: 4, height: 2, axis: 2, wedge: 0, jitter: 0 },
        { op: 'combine', kind: 'subtract', a: 0, b: 0 },
        { op: 'push', face: 354, steps: 5, reach: 3 },
    ],
};

it('hunt bucket 472692e461 (run-115 case): push paper', async () => {
    await expectCleanReplay('verbs/frame', '472692e461', CASE);
}, 120_000);
