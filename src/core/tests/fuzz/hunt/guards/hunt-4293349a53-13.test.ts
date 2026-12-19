// Guard for fuzz hunt bucket 4293349a53, the case run 70 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a cylinder whose wall the box's corner edge lies along,
// 7e-7 into it, the box's two sides at that edge leaving the wall. The
// solids touch along a line inside the wall, with surface kept on both
// sides of it: refused in one order (`sew:line-contact`), the fallback's
// answer in the other. The touch is now kept and never shared, as at a
// point: two solids, each with its own surface along the line (kernel
// issue 627).
const CASE_LINE_CONTACT: unknown = {"steps":[{"op":"box","root":true,"at":[0,5,2],"size":[5,1,1],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[1,1,1],"radius":1,"height":2,"axis":1,"wedge":0,"jitter":0},{"op":"push","face":1,"steps":3,"reach":0},{"op":"cylinder","root":true,"at":[5,3,1],"radius":4,"height":3,"axis":0,"wedge":0,"jitter":3},{"op":"combine","kind":"unite","a":0,"b":0},{"op":"combine","kind":"unite","a":0,"b":1}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (box edge along a cylinder's wall)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_LINE_CONTACT);
}, 120_000);
