// Guard for fuzz hunt bucket 960655813e (hunt run 115, verbs/frame).
// A square swept along a bent path: in the imprint after it, the face-face tracer read a span whose
// angle round one surface runs on by more than half a turn as a seam crossing, found no seam in it,
// and recursed until the stack ran out. A span the bisection finds no jump in is now a plain span.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 960655813e -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'sweep', size: 3, path: [[0, 0, -3], [-1, -3, -2], [2, -2, 2]], circle: false },
    ],
};

it('hunt bucket 960655813e (run-115 case): sweep threw', async () => {
    await expectCleanReplay('verbs/frame', '960655813e', CASE);
}, 120_000);
