// Guard for fuzz hunt bucket 2f572970a6, fifth case (hunt run 88, branch rerun, verbs/random).
// A push straight in on a box joined it to a solid that already touched it (the push's join read every
// closed shell whose box met the pushed face's); the union left a model the postcondition gate rolled back.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [0, 0, 3], size: [5, 4, 2], turn: 1, jitter: 0 },
        { op: 'box', root: true, at: [1, 2, 0], size: [4, 1, 3], turn: 3, jitter: 0 },
        { op: 'box', root: true, at: [1, 4, 5], size: [1, 5, 4], turn: 3, jitter: 4 },
        { op: 'skin', a: 61, b: 897 },
        { op: 'fold', size: [2, 1, 0], crease: 2, degrees: 90 },
        { op: 'fold', size: [3, 2, 0], crease: 2, degrees: -180 },
        { op: 'sweep', size: 3, path: [[-1, -3, -1]], circle: false },
        { op: 'push', face: 432, steps: -5, reach: 3 },
    ],
};

it('hunt bucket 2f572970a6 (b1 < 0 case): push postcondition-refused: push/postcondition-refused', async () => {
    await expectCleanReplay('verbs/random', '2f572970a6', CASE);
}, 120_000);
