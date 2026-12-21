// Guard for fuzz hunt bucket 4293349a53, the smallest case run 66 hit on
// main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a half cylinder whose flat side lies in the box's side
// plane and whose top line lies along the box's bottom edge, 1e-6 off it:
// the two touch along that edge, the wall tangent to the box's bottom.
// Each keeps its own edge there, joined as two uses of one. One order: B's
// ends were moved onto A's, which left B's arc 1.3e-6 off its end
// (`validate:invalid`). The other: the wall and the box's bottom leave the
// edge at one angle, read 1e-7 apart by the weld's rounding, and in that
// order the wall came between the box's two faces, so the join was
// refused (`sew:more-than-two-uses`) and the fallback failed. A moved end
// now takes the gap as its tolerance, and faces tangent to 1e-6 are
// ordered by how they turn away from the edge.
const CASE_TANGENT_EDGE: unknown = {"steps":[{"op":"box","root":false,"at":[4,0,6],"size":[1,1,1],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[4,0,5],"radius":2,"height":1,"axis":2,"wedge":1,"jitter":3},{"op":"offset","mode":"wall","face":1,"steps":-2,"reach":0},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (half cylinder touching a box along its edge)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_TANGENT_EDGE);
}, 120_000);
