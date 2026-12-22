// Guard for fuzz hunt bucket d288001ffe, the case hunt run 85 hit on 22 December (target verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: true, at: [5, 1, 0], radius: 3, height: 3, axis: 0, wedge: 3, jitter: 0 },
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'cylinder', root: true, at: [0, 0, 0], radius: 1, height: 1, axis: 0, wedge: 1, jitter: 0 },
        { op: 'box', root: true, at: [5, 1, 0], size: [1, 2, 4], turn: 2, jitter: 0 },
        { op: 'offset', mode: 'move', face: 379, steps: -2, reach: 1 },
        { op: 'net', size: [1, 1, 1], turn: 0 },
        { op: 'push', face: 372, steps: 1, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (run-85 case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/frame', 'd288001ffe', CASE);
}, 120_000);
