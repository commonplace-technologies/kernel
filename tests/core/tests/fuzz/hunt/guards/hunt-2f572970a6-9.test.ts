// Guard for fuzz hunt bucket 2f572970a6, ninth case (hunt run 107, verbs/revolve-push).
// A push of 1e-6 joined a box to a revolved ring it touches. Two causes, either one enough:
// the split of a quarter circle asked for a point 6.4e-7 of its sweep from an end was held 1e-6
// of the sweep in, so the cut landed 0.57 um from where the box was cut and the two cuts were
// not matched; and the sheet carried back onto the joined solid went to the first of two edges
// 1e-6 apart instead of the nearer, leaving arcs off their vertices. The gate rolled the push back.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 1, width: 1, height: 1, degrees: 360, circle: false, root: true, at: [0, 1] },
        { op: 'revolve', inner: 0, width: 2, height: 1, degrees: 0, circle: false, root: true, at: [1, 1] },
        { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
        { op: 'push', face: 23, steps: -2, reach: 3 },
    ],
};

it('hunt bucket 2f572970a6 (run-107 case): push postcondition-refused', async () => {
    await expectCleanReplay('verbs/revolve-push', '2f572970a6', CASE);
}, 120_000);
