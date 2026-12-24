// Guard for fuzz hunt bucket 7d1ad5a6a1, second case (branch hunt rerun with seed 92, verbs/revolve-push).
// A frame inset at its closing distance on the flat side of a thin revolve whose upper wall was pushed to its
// axis draws its spokes as lines. The second spoke runs from a corner to the end of the first, a loose line in
// the face; another part of the solid touches the corner along the axis. The draw read the corner's edge on
// the axis as interference and fell to the plain line, which may not divide a flat face (it threw).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 7d1ad5a6a1 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 0, width: 1, height: 2, degrees: 1, circle: false, root: false, at: [0, 0] },
        { op: 'push', face: 190, steps: -1, reach: 0, near: false },
        { op: 'offset', mode: 'inset', face: 319, steps: 1, reach: 1, near: false },
    ],
};

it('hunt bucket 7d1ad5a6a1 (run-92 rerun case): offset threw', async () => {
    await expectCleanReplay('verbs/revolve-push', '7d1ad5a6a1', CASE);
}, 120_000);
