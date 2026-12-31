// Guard for fuzz hunt bucket 6c970ea399, sixth case (hunt run 112, verbs/revolve-push).
// A round wall whose cylinder runs on into the face beside it at one end, with another solid's
// round wall beside its other end, pulled out by 0.25. The Offset's sweep took it: the shell was
// joined, and the curved neighbor's region was then cut from the result whole, taking the solid's
// own material with it (51.68 -> 41.54). The direct push builds it, as on 0.2.0.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 6c970ea399 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 3, width: 4, height: 1, degrees: 360, circle: false, root: true, at: [2, 0] },
        { op: 'revolve', inner: 3, width: 4, height: 5, degrees: 270, circle: false, root: true, at: [4, 2] },
        { op: 'push', face: 118, steps: -5, reach: 0, near: true },
        { op: 'push', face: 391, steps: 2, reach: 2, near: true },
    ],
};

it('hunt bucket 6c970ea399 (run-112 case): pull lost volume', async () => {
    await expectCleanReplay('verbs/revolve-push', '6c970ea399', CASE);
}, 120_000);
