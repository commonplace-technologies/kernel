// Guard for fuzz hunt bucket 4a291430ee (hunt run 107, verbs/revolve-push).
// A push joined a revolved ring to a cylinder. The arc split where the cylinder's cut met the
// ring was held 1e-6 of the sweep in from the arc's end, so the opening the cut left in the
// curved face lay off the face's surface and could not be mapped to its parameters: the
// Boolean threw (inner-loop-uv-inverse-failed).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 4a291430ee -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 0, width: 3, height: 2, degrees: 270, circle: true, root: true, at: [0, 0] },
        { op: 'cylinder', root: true, at: [0, 1, 4], radius: 4, height: 2, axis: 1, wedge: 0, jitter: 2 },
        { op: 'push', face: 505, steps: -3, reach: 3, near: true },
        { op: 'push', face: 512, steps: -2, reach: 1, near: true },
    ],
};

it('hunt bucket 4a291430ee (run-107 case): Boolean threw on a curved face with an opening', async () => {
    await expectCleanReplay('verbs/revolve-push', '4a291430ee', CASE);
}, 120_000);
