// Guard for fuzz hunt bucket hang-verbs-frame: the case run 45 still hit after
// the first fix (whose guard is hunt-hang-verbs-frame.test.ts), cut down to the
// one step that hung. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A square swept along a sharp bend: two walls of the sweep share a rail and
// cross near it. The curve where they cross read some of its points off the
// shared rail (where every pair of rulings meets), so it jumped between the
// rail and itself, and the curve-crossing subdivision split across each jump
// for hours.
const CASE_SHARED_RAIL: unknown = {"steps":[{"op":"sweep","size":1,"path":[[-1,-3,-1],[-2,0,1],[3,0,-1]],"circle":false}]};

it("hunt bucket hang-verbs-frame: verbs/frame hang (a sweep's walls crossing beside their shared rail)", async () => {
    await expectCleanReplay("verbs/frame", "hang-verbs-frame", CASE_SHARED_RAIL);
}, 120_000);
