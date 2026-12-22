// Guard for fuzz hunt bucket b5f862225b, second case (hunt run 85, from the triage job's hunt-case line).
// A quarter cylinder's flat side pushed 2.5e-6 into the piece two crossed
// cylinders share, then subtracted from it: the imprint left the section
// ellipse a band past its vertex, the sew read the piece's own corner as a
// seam stub and contracted it, and the flat side was twisted.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'cylinder', root: false, at: [2, 2, 0], radius: 2, height: 5, axis: 0, wedge: 1, jitter: 0 },
        { op: 'cylinder', root: true, at: [2, 2, 0], radius: 2, height: 3, axis: 2, wedge: 2, jitter: 0 },
        { op: 'combine', kind: 'intersect', a: 0, b: 0 },
        { op: 'fold', size: [2, 1, 0], crease: 0, degrees: 0 },
        { op: 'push', face: 500, steps: -5, reach: 3 },
        { op: 'combine', kind: 'subtract', a: 0, b: 0 },
    ],
};

it('hunt bucket b5f862225b: combine paper: a paper face became not paper: ruled none (case 2)', async () => {
    await expectCleanReplay('verbs/frame', 'b5f862225b', CASE);
}, 120_000);
