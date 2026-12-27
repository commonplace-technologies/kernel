// Guard for fuzz hunt bucket 2f572970a6, eighth case (hunt run 101, verbs/revolve-push).
// A push joined two revolved solids; a sheet left standing inside the first one was carried
// back onto a line the joined solid touches itself along, so the line held a single copy with
// the sheet in its ring beside another copy with none. The face-side walk counted the two copies
// as separate lines, joined the solid's inside to its outside round the sheet, and the gate
// rolled the push back (b1 negative).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 1, width: 2, height: 1, degrees: 40, circle: false, root: true, at: [3, 0] },
        { op: 'revolve', inner: 1, width: 1, height: 2, degrees: 1, circle: false, root: true, at: [4, 1] },
        { op: 'push', face: 85, steps: 1, reach: 0, near: true },
    ],
};

it('hunt bucket 2f572970a6 (run-101 case): push postcondition-refused', async () => {
    await expectCleanReplay('verbs/revolve-push', '2f572970a6', CASE);
}, 120_000);
