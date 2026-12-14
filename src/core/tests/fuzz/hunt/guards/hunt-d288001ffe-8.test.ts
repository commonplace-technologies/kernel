// Guard for fuzz hunt bucket d288001ffe, the case it reopened with on 13 December (hunt run 43, target verbs/random).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// A wedge joined to a prism's wall touches the wall's outline twice; the wall's flat triangulation lost its hole.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: false, at: [0, 0, 0], size: [3, 2, 1], turn: 1, jitter: 0 },
        { op: 'cylinder', root: true, at: [0, 2, 3], radius: 2, height: 2, axis: 1, wedge: 3, jitter: 0 },
        { op: 'loft', size: [1, 1, 1], top: [0, 0, 0], turn: 0, circle: false },
        { op: 'box', root: false, at: [0, 1, 0], size: [2, 1, 1], turn: 0, jitter: 0 },
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'combine', kind: 'intersect', a: 44, b: 0 },
        { op: 'box', root: true, at: [0, 0, 2], size: [2, 3, 2], turn: 1, jitter: 3 },
        { op: 'push', face: 110, steps: 1, reach: 0 },
    ],
};

it('hunt bucket d288001ffe (13 December case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/random', 'd288001ffe', CASE);
}, 120_000);
