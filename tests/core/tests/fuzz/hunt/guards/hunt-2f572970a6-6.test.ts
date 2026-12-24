// Guard for fuzz hunt bucket 2f572970a6, sixth case (hunt run 92, verbs/random).
// A push straight in on a box joined it to a solid that already touched it (the push's join read every
// closed shell whose box met the pushed face's); the union left a model the postcondition gate rolled back.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [6, 1, 2], size: [4, 1, 1], turn: 0, jitter: 1 },
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 1, height: 1, axis: 0, wedge: 0, jitter: 0 },
        { op: 'push', face: 283, steps: 3, reach: 0 },
        { op: 'skin', a: 293, b: 39 },
        { op: 'box', root: true, at: [0, 0, 2], size: [6, 2, 1], turn: 0, jitter: 3 },
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'push', face: 444, steps: -5, reach: 3 },
    ],
};

it('hunt bucket 2f572970a6 (run-92 case): push postcondition-refused: push/postcondition-refused', async () => {
    await expectCleanReplay('verbs/random', '2f572970a6', CASE);
}, 120_000);
