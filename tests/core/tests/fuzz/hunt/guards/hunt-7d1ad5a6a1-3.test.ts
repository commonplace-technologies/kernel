// Guard for fuzz hunt bucket 7d1ad5a6a1, third case (hunt run 115, verbs/frame).
// A box mirrored in place, then a face inset: Mirror moved the corners without updating the
// spatial index, so the inset's seed-face lookup read the faces where they had been and
// disagreed with the whole-mesh read. Mirror now re-indexes what it moved.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 7d1ad5a6a1 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'mirror', solid: 0, axis: 1, by: [0, -1, 0], copy: false, gap: 0 },
        { op: 'offset', mode: 'inset', face: 2, steps: 1, reach: 1 },
    ],
};

it('hunt bucket 7d1ad5a6a1 (run-115 case): offset threw', async () => {
    await expectCleanReplay('verbs/frame', '7d1ad5a6a1', CASE);
}, 120_000);
