// Guard for fuzz hunt bucket d288001ffe, the case hunt run 88 hit on 23 December (target verbs/frame).
// A push of a flat face by two micrometers rebuilt the solid, and the re-fit read two straight edges
// of a ruled wall meeting at a corner (a plane through a ruling of a hyperbolic paraboloid meets it
// in two lines) as one curve through the corner; the faces there triangulated across it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'box', root: true, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 1, height: 1, axis: 0, wedge: 1, jitter: 0 },
        { op: 'loft', size: [2, 1, 3], top: [2, -1, 1], turn: 1, circle: false },
        { op: 'push', face: 414, steps: -5, reach: 0 },
        { op: 'push', face: 96, steps: -4, reach: 3 },
    ],
};

it('hunt bucket d288001ffe (run-88 case): push measure: kernel volume <n> but the surface encloses <n>', async () => {
    await expectCleanReplay('verbs/frame', 'd288001ffe', CASE);
}, 120_000);
