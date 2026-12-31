// Guard for fuzz hunt bucket 5ec1b3e312, second case (hunt run 112, verbs/revolve-push).
// A circle drawn inside a rectangle, touching one of its sides, left a profile whose outline
// passes through that corner twice. The revolve built its stations per corner, so the two visits
// shared one copy and the build threw at any angle. Each visit now gets its own corner: the solid
// touches itself along the circle the corner sweeps, its two edges kept apart.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 5ec1b3e312 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 0, width: 1, height: 2, degrees: 0, circle: true, root: true, at: [5, 0] },
        { op: 'revolve', inner: 2, width: 4, height: 2, degrees: 1, circle: false, root: true, at: [0, 0] },
    ],
};

it('hunt bucket 5ec1b3e312 (run-112 case): revolve threw', async () => {
    await expectCleanReplay('verbs/revolve-push', '5ec1b3e312', CASE);
}, 120_000);
