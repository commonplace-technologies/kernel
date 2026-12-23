// Guard for fuzz hunt bucket a9311b0f60, second case (hunt run 88, verbs/random).
// A push of a cylinder wall by three micrometers carried a skin back onto the result: joining the
// sheet's arc to the moved wall's arc (centers 3e-6 apart) split the sheet's arc at a point past
// its own end, and a refused join left the sheet's ends moved.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: a9311b0f60 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'cylinder', root: false, at: [4, 2, 2], radius: 2, height: 1, axis: 2, wedge: 1, jitter: 4 },
        { op: 'skin', a: 778, b: 881 },
        { op: 'push', face: 445, steps: -6, reach: 3 },
    ],
};

it('hunt bucket a9311b0f60 (run-88 case): push threw', async () => {
    await expectCleanReplay('verbs/random', 'a9311b0f60', CASE);
}, 120_000);
