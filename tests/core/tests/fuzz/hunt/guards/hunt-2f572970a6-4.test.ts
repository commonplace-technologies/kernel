// Guard for fuzz hunt bucket 2f572970a6, fourth case (hunt run 88, verbs/random).
// A push grew one box into another beside a skin; the fuse rebuilt the corner the skin's
// crossing curve ends at, and the carried sheet's corner merged onto it without its tolerance
// (ADR-126), so the curve's end stood 4.8e-6 off an exact vertex.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [1, 1, 0], size: [1, 3, 1], turn: 2, jitter: 3 },
        { op: 'box', root: true, at: [0, 2, 0], size: [4, 1, 4], turn: 1, jitter: 0 },
        { op: 'skin', a: 898, b: 418 },
        { op: 'push', face: 226, steps: 1, reach: 0 },
    ],
};

it('hunt bucket 2f572970a6 (run-88 case): push postcondition-refused: push/postcondition-refused', async () => {
    await expectCleanReplay('verbs/random', '2f572970a6', CASE);
}, 120_000);
