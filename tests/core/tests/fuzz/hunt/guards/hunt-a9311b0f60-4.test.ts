// Guard for fuzz hunt bucket a9311b0f60, fourth case (hunt run 110, verbs/revolve-push).
// A refused push was tried again with arcs of one circle joined (`joinCircleArcs`). One vertex
// between two arcs was also a corner of a second solid touching the first there: its ring read
// only the first solid's two edges, so the arcs were joined and the vertex deleted while the
// second solid's edges still ended at it. The part's saved copy no longer loaded, and the push threw.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: a9311b0f60 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 1, width: 3, height: 4, degrees: 270, circle: false, root: true, at: [6, 1] },
        { op: 'cylinder', root: true, at: [3, 4, 0], radius: 6, height: 6, axis: 1, wedge: 0, jitter: 1 },
        { op: 'push', face: 75, steps: -6, reach: 1, near: true },
        { op: 'push', face: 365, steps: 5, reach: 0, near: true },
    ],
};

it('hunt bucket a9311b0f60 (run-110 case): push threw', async () => {
    await expectCleanReplay('verbs/revolve-push', 'a9311b0f60', CASE);
}, 120_000);
