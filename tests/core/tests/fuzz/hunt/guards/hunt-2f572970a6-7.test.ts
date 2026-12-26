// Guard for fuzz hunt bucket 2f572970a6, seventh case (hunt run 99, verbs/revolve-push).
// A push joined two solids, and the sheets standing on them were split off and carried back.
// Two sheets met on one edge that no solid face was on; splitting them off the solid gave each
// sheet's fan a vertex of its own at that edge's end, though both sheets were uses of the edge,
// so the radial ring spanned two vertices and the gate rolled the push back.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 1, width: 2, height: 1, degrees: 360, circle: false, root: true, at: [6, 1] },
        { op: 'revolve', inner: 3, width: 1, height: 2, degrees: 0, circle: false, root: true, at: [2, -1] },
        { op: 'cylinder', root: true, at: [2, 0, 0], radius: 1, height: 1, axis: 0, wedge: 1, jitter: 0 },
        { op: 'push', face: 334, steps: 1, reach: 0, near: false },
    ],
};

it('hunt bucket 2f572970a6 (run-99 case): push postcondition-refused', async () => {
    await expectCleanReplay('verbs/revolve-push', '2f572970a6', CASE);
}, 120_000);
