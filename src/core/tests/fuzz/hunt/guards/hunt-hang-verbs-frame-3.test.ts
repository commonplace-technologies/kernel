// Guard for fuzz hunt bucket hang-verbs-frame: a case the seed-45 rerun hit
// after the second fix (whose guard is hunt-hang-verbs-frame-2.test.ts), cut
// down to the subtract that hung. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two pushed cylinders and a net, then a subtract: a curve the cut traces
// starts on the seam of a closed band, its first point read on one side of
// the seam and the bisection's on the other at the same parameter. The chart
// of the curve split that zero-length stretch at the seam again, and the
// search for the seam ruling stepped out from a step of zero forever.
const CASE_SEAM_AT_START: unknown = {"steps":[{"op":"cylinder","root":false,"at":[4,6,4],"radius":5,"height":4,"axis":1,"wedge":1,"jitter":3},{"op":"cylinder","root":true,"at":[4,6,2],"radius":2,"height":6,"axis":0,"wedge":0,"jitter":0},{"op":"push","face":333,"steps":4,"reach":1},{"op":"net","size":[3,1,2],"turn":3},{"op":"push","face":242,"steps":1,"reach":2},{"op":"combine","kind":"subtract","a":24,"b":37}]};

it("hunt bucket hang-verbs-frame: verbs/frame hang (a curve starting on a closed band's seam)", async () => {
    await expectCleanReplay("verbs/frame", "hang-verbs-frame", CASE_SEAM_AT_START);
}, 120_000);
