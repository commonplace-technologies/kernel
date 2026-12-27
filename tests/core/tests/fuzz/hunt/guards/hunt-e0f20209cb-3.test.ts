// Guard for fuzz hunt bucket e0f20209cb, third case (branch rerun of hunt run 101, verbs/revolve-push).
// A round wall that is part of a turn (a revolve pushed in twice) was given a wall behind it. Its
// copy, a quad between two arcs, was left flat: the kernel measured it by its chord (1.8% short
// of the wall's volume) while the triangles drew it round.
// Issue: the `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e0f20209cb -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 2, width: 3, height: 1, degrees: 75, circle: false, root: false, at: [0, 0] },
        { op: 'push', face: 0, steps: -1, reach: 0, near: false },
        { op: 'push', face: 292, steps: -4, reach: 0, near: false },
        { op: 'offset', mode: 'wall', face: 100, steps: -1, reach: 1, near: false },
    ],
};

it('hunt bucket e0f20209cb (run-101 rerun case): offset measure', async () => {
    await expectCleanReplay('verbs/revolve-push', 'e0f20209cb', CASE);
}, 120_000);
