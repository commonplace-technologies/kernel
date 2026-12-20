// Guard for fuzz hunt bucket d288001ffe, the case hunt run 70 hit on 18 December (target verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: true, at: [0, 0, 0], radius: 1, height: 1, axis: 0, wedge: 0, jitter: 0 },
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'offset', mode: 'wall', face: 1, steps: -2, reach: 0 },
        { op: 'push', face: 0, steps: 1, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (run-70 case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/frame', 'd288001ffe', CASE);
}, 120_000);
