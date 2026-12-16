// Guard for fuzz hunt bucket d288001ffe, the case run 57 hit (target verbs/random).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'box', root: false, at: [0, 0, 0], size: [2, 3, 1], turn: 0, jitter: 0 },
        { op: 'skin', a: 491, b: 258 },
        { op: 'net', size: [1, 1, 1], turn: 0 },
        { op: 'push', face: 260, steps: -2, reach: 0 },
        { op: 'push', face: 314, steps: -1, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (run 57 case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/random', 'd288001ffe', CASE);
}, 120_000);
