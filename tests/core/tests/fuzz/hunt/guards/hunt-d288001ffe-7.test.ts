// Guard for fuzz hunt bucket d288001ffe, seventh case (hunt run 45, main c374bea, target verbs/random).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [1, 0, 1], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'box', root: false, at: [0, 0, 0], size: [2, 1, 4], turn: 0, jitter: 1 },
        { op: 'combine', kind: 'subtract', a: 0, b: 0 },
        { op: 'push', face: 0, steps: -1, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (run 45): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/random', 'd288001ffe', CASE);
}, 120_000);
