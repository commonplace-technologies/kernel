// Guard for fuzz hunt bucket 4293349a53, the smallest case a seed-51 rerun
// of the hunt hit after its run-51 fix. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box turned 1e-7 rad about z, pushed, cut by a cylinder whose axis lies
// in the box's side plane to within that turn. The side's section of the
// wall is an ellipse 1e7 long whose two conjugate semi-diameters (7e6
// each) are 1e-14 from antiparallel; read through them, a point's angle
// came off a cancelled determinant, and a seam split found a point past
// the edge's ends and threw in place, while the moved copies left the
// ellipse unpartnered. Both fell back, and the intersect after them was
// empty in one operand order and exact in the other. The ellipse is now
// written on its principal axes, and every frame is exact.
const CASE_SKEWED_ELLIPSE: unknown = {"steps":[{"op":"box","root":false,"at":[5,5,1],"size":[3,1,5],"turn":3,"jitter":0},{"op":"box","root":true,"at":[0,0,0],"size":[3,5,1],"turn":1,"jitter":3},{"op":"cylinder","root":true,"at":[4,5,5],"radius":4,"height":1,"axis":2,"wedge":3,"jitter":3},{"op":"push","face":90,"steps":4,"reach":2},{"op":"cylinder","root":true,"at":[5,5,5],"radius":5,"height":1,"axis":0,"wedge":3,"jitter":1},{"op":"combine","kind":"subtract","a":56,"b":52},{"op":"combine","kind":"intersect","a":57,"b":64}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (box side all but along a cylinder's axis)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_SKEWED_ELLIPSE);
}, 120_000);
