// Guard for fuzz hunt bucket a039bd23a4, fourth case (branch hunt rerun with seed 99, verbs/random).
// The third case's model pushed in instead of out, then an inward wall 1 thick on its twisted
// face. The re-fitted copy of the face's arc, through the copies of its ends and its midpoint,
// ran the long way round (a 334° arc of radius 2.9 for a quarter circle of 0.25) once the
// midpoint's copy left the stretch between the ends', and the wall came out inside out. The
// wall is now refused past that thickness.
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
        { op: 'push', face: 218, steps: -1, reach: 0 },
        { op: 'offset', mode: 'wall', face: 3, steps: -2, reach: 0 },
    ],
};

it('hunt bucket a039bd23a4 (seed-99 rerun case): offset postcondition-refused', async () => {
    await expectCleanReplay('verbs/random', 'a039bd23a4', CASE);
}, 120_000);
