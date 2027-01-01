// Guard for fuzz hunt bucket 8365c9b4ee, fourth case (the branch rerun of hunt seed 115, verbs/frame).
// The third case's quarter cylinder and its mirror copy, the other face pulled out by 1.5e-6. The
// union of the two bounded 1e-13 less than the two apart, in rounding alone, past the weld band
// cubed, so the join took it for an overlap the push made and fused the copy. The overlap is now
// read to the volume's resolution.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8365c9b4ee -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: false, at: [0, 0, 0], radius: 1, height: 2, axis: 0, wedge: 2, jitter: 0 },
        { op: 'mirror', solid: 0, axis: 2, by: [0, 0, 0], copy: true, gap: 0 },
        { op: 'push', face: 1, steps: 3, reach: 3 },
    ],
};

it('hunt bucket 8365c9b4ee (seed-115 rerun case): push paper', async () => {
    await expectCleanReplay('verbs/frame', '8365c9b4ee', CASE);
}, 120_000);
