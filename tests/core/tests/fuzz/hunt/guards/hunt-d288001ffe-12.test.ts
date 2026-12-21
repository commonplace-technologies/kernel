// Guard for fuzz hunt bucket d288001ffe, the case hunt run 66 hit on 17 December (target verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 5, height: 1, axis: 0, wedge: 3, jitter: 0 },
        { op: 'push', face: 1, steps: -2, reach: 0 },
        { op: 'push', face: 0, steps: -6, reach: 2 },
    ],
};

it('hunt bucket d288001ffe (run-66 case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/frame', 'd288001ffe', CASE);
}, 120_000);
