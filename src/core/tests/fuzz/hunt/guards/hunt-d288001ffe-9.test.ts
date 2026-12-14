// Guard for fuzz hunt bucket d288001ffe, the case a seed-45 rerun on 14 December hit (target verbs/random; it fails on main c374bea too).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// A box corner pokes through a cylinder's end; its side pushed out slid the end's hole off the end's plane.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: false, at: [0, 1, 0], radius: 4, height: 3, axis: 2, wedge: 0, jitter: 0 },
        { op: 'box', root: false, at: [0, 0, 0], size: [3, 3, 1], turn: 1, jitter: 0 },
        { op: 'combine', kind: 'unite', a: 0, b: 0 },
        { op: 'push', face: 384, steps: 2, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (seed-45 rerun case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/random', 'd288001ffe', CASE);
}, 120_000);
