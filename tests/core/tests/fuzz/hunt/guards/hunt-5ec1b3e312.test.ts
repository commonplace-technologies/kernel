// Guard for fuzz hunt bucket 5ec1b3e312 (hunt run 101, verbs/revolve-push).
// A circle drawn across a revolved solid left a profile piece that is a circular segment whose
// straight side is in pieces. Revolving it turned the arc into a chord collinear with the other
// corners, so the face built from the chords had no plane and the revolve threw.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 5ec1b3e312 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 0, width: 4, height: 1, degrees: 56, circle: false, root: true, at: [0, 0] },
        { op: 'revolve', inner: 0, width: 4, height: 5, degrees: 1, circle: true, root: true, at: [0, 1] },
    ],
};

it('hunt bucket 5ec1b3e312 (run-101 case): revolve threw', async () => {
    await expectCleanReplay('verbs/revolve-push', '5ec1b3e312', CASE);
}, 120_000);
