// Guard for fuzz hunt bucket d288001ffe, the case the seed-57 rerun on 16 December hit (target verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [4, 2, 0], size: [5, 1, 2], turn: 0, jitter: 0 },
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'fold', size: [2, 1, 0], crease: 0, degrees: 0 },
        { op: 'cylinder', root: true, at: [2, 2, 2], radius: 1, height: 3, axis: 1, wedge: 1, jitter: 3 },
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 1, height: 1, axis: 0, wedge: 1, jitter: 0 },
        { op: 'push', face: 304, steps: 1, reach: 0 },
        { op: 'push', face: 463, steps: 1, reach: 0 },
        { op: 'push', face: 95, steps: -4, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (seed-57 rerun case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/frame', 'd288001ffe', CASE);
}, 120_000);
