// Guard for fuzz hunt bucket fb9ff3ce53, the smallest case hunt run 51 hit
// on main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two crossed cylinders whose walls are tangent at one point, the smaller
// one's end cap through that point, 7e-10 into each other: they only touch
// there. In place the imprint read the touch as a line the solids touch
// along; moved, as a loop of seam edges 5e-5 across on one operand and
// nothing on the other (`imprint:unpartnered`), so the two frames refused
// with different codes after the fallback failed too. A loop on one
// operand whose every chord stays on the other's boundary is now read as a
// touch (`imprint:point-touch`) and gives the pinched refusal in every
// frame (ADR-110 ruling 5).
const CASE_TANGENT_POINT: unknown = {"steps":[{"op":"cylinder","root":false,"at":[1,4,2],"radius":2,"height":5,"axis":0,"wedge":3,"jitter":0},{"op":"cylinder","root":false,"at":[0,0,2],"radius":6,"height":4,"axis":1,"wedge":0,"jitter":2},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (crossed cylinders tangent at a point)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_TANGENT_POINT);
}, 120_000);
