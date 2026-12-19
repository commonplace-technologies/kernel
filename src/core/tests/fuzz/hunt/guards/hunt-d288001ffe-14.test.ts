// Guard for fuzz hunt bucket d288001ffe, the case hunt run 73 hit on 19 December (target verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [2, 0, 1], size: [2, 1, 1], turn: 2, jitter: 3 },
        { op: 'cylinder', root: true, at: [2, 0, 3], radius: 3, height: 1, axis: 1, wedge: 3, jitter: 2 },
        { op: 'offset', mode: 'wall', face: 388, steps: 4, reach: 0 },
        { op: 'push', face: 418, steps: -5, reach: 2 },
        { op: 'push', face: 76, steps: -2, reach: 2 },
    ],
};

it('hunt bucket d288001ffe (run-73 case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/frame', 'd288001ffe', CASE);
}, 120_000);
