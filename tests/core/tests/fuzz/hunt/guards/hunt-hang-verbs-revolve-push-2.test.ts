// Guard for fuzz hunt bucket hang-verbs-revolve-push, second case (branch rerun of hunt run 101).
// Three partial tori (270-degree turns of circles) revolved beside each other, then a freeform face pushed and a trimmed face beside it
// pushed out. The second push's union crossed two curves where patches meet that lie almost
// along each other: every pair of pieces seeded a Newton–Raphson refinement, millions of points
// each a solve on the patches, and the case ran past the shard's time. Beside a stretch the two
// curves are known to share, each resolution of the crossing solve now has a budget of points
// (growing fourfold per resolution); past it the pair is unresolved.
// Issue: the `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: hang-verbs-revolve-push -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 0, width: 4, height: 3, degrees: 270, circle: true, root: true, at: [5, 5] },
        { op: 'revolve', inner: 1, width: 3, height: 2, degrees: 270, circle: true, root: true, at: [3, 6] },
        { op: 'revolve', inner: 0, width: 5, height: 3, degrees: 270, circle: true, root: true, at: [4, 3] },
        { op: 'push', face: 241, steps: 1, reach: 1 },
        { op: 'push', face: 392, steps: 5, reach: 0, near: true },
    ],
};

it('hunt bucket hang-verbs-revolve-push (run-101 rerun case): runs to the end', async () => {
    await expectCleanReplay('verbs/revolve-push', 'hang-verbs-revolve-push', CASE);
}, 400_000);
