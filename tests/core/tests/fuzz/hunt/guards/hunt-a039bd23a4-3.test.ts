// Guard for fuzz hunt bucket a039bd23a4, third case (hunt run 99, verbs/random).
// An inward wall 2 thick on a twisted face of a skin slab 0.5 thick: the re-fitted far side's
// corners move at rates that differ in direction, so one edge of the copy turned over without
// shrinking to nothing, and the wall came out inside out (rolled back by the gate). The wall is
// now refused past where an edge of its copy turns square to the edge it copies.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: a039bd23a4 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'cylinder', root: false, at: [-1, 0, 0], radius: 1, height: 1, axis: 0, wedge: 1, jitter: 0 },
        { op: 'loft', size: [1, 0, -1], top: [0, 0, 0], turn: 0, circle: true },
        { op: 'combine', kind: 'unite', a: 0, b: 0 },
        { op: 'skin', a: 2, b: 639 },
        { op: 'push', face: 218, steps: 1, reach: 0 },
        { op: 'offset', mode: 'wall', face: 3, steps: -4, reach: 0 },
    ],
};

it('hunt bucket a039bd23a4 (run-99 case): offset postcondition-refused', async () => {
    await expectCleanReplay('verbs/random', 'a039bd23a4', CASE);
}, 120_000);
