// Guard for fuzz hunt bucket fb9ff3ce53, the case hunt run 45 hit on main,
// shrunk on that run's shards. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A 270° cylinder sector minus a box turned 45° whose corner edge lies on
// the sector's axis and whose far corner touches the wall, the box side
// there tangent to it. Between the corner and the line where the wall, a
// micron out of true, crosses that side 1.5e-3 away, a strip of the side
// lies on the wall within the weld. Its sample read it `in` in place and
// `on` moved, so the sew found the seam beside it kept on one side only
// in place (and fell back) while the moved copies were refused for
// touching along the axis. The strip is now read on the wall wherever it
// lies within the weld of it.
const CASE_TANGENT_STRIP: unknown = {"steps":[{"op":"box","root":false,"at":[1,5,2],"size":[2,3,4],"turn":2,"jitter":0},{"op":"cylinder","root":false,"at":[1,5,1],"radius":4,"height":2,"axis":0,"wedge":3,"jitter":3},{"op":"combine","kind":"subtract","a":1,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (strip of a side tangent to a wall, within the weld)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_TANGENT_STRIP);
}, 120_000);
