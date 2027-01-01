// Guard for fuzz hunt bucket 8365c9b4ee, third case (hunt run 115, verbs/frame).
// A quarter cylinder with its mirror copy resting on top, a side pulled out by 1.5e-6: the push's
// join fused the copy, which only touched the solid before the push, and the weld dragged its
// corner by the pull, twisting its wall off paper. A solid that touched before and that the push
// swept nothing into now stays apart.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8365c9b4ee -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 1, height: 2, axis: 0, wedge: 2, jitter: 0 },
        { op: 'mirror', solid: 0, axis: 2, by: [0, 0, 0], copy: true, gap: 0 },
        { op: 'push', face: 0, steps: 3, reach: 3 },
    ],
};

it('hunt bucket 8365c9b4ee (run-115 case): push paper', async () => {
    await expectCleanReplay('verbs/frame', '8365c9b4ee', CASE);
}, 120_000);
