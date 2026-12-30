// Guard for fuzz hunt bucket d288001ffe, eighteenth case (hunt run 107, verbs/revolve-push).
// A push of a flat face at y = 2.5 into a revolved ring: the new side wall's edge lies on a torus
// the plane touches along its bottom circle, so the face x face march ran along the edge of the
// wall's domain. Asked where a step crossed that edge, it took a root far back along it (every
// point of the edge is one) and traced the edge twice, out and back: a sliver face whose loop
// crossed itself, measured 0.93 short of the volume the surface encloses.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 1, width: 2, height: 3, degrees: 270, circle: true },
        { op: 'revolve', inner: 3, width: 4, height: 4, degrees: 270, circle: true, root: true, at: [0, 0] },
        { op: 'revolve', inner: 1, width: 6, height: 5, degrees: 270, circle: false, root: true, at: [0, 5] },
        { op: 'push', face: 203, steps: 0, reach: 3, near: true },
        { op: 'push', face: 29, steps: -3, reach: 0 },
        { op: 'push', face: 432, steps: 5, reach: 1, near: true },
    ],
};

it('hunt bucket d288001ffe (run-107 case): push measure', async () => {
    await expectCleanReplay('verbs/revolve-push', 'd288001ffe', CASE);
}, 240_000);
