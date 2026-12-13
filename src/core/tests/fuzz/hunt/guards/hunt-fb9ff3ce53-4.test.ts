// Guard for fuzz hunt bucket fb9ff3ce53, the case hunt run 39 hit on main,
// shrunk on that run's shards. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a half cylinder that touches it at one corner: the
// cylinder's rim arc runs tangent to the box's edge there, a jitter of 1e-9
// into the box, so it crosses the box's side at two points 3.7e-5 apart. In
// some frames the imprint cut that stretch as a seam the two solids only
// touch along, a line on the box and an arc on the cylinder; the join of the
// two edges as two uses read edges of one kind only, so the exact engine
// refused, the fallback failed, and the union was refused in that frame.
const CASE_TANGENT_RIM_AT_CORNER: unknown = {"steps":[{"op":"box","root":false,"at":[4,4,2],"size":[1,1,1],"turn":3,"jitter":0},{"op":"cylinder","root":false,"at":[2,2,2],"radius":4,"height":2,"axis":1,"wedge":1,"jitter":2},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (rim arc tangent to a box edge at a shared corner)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_TANGENT_RIM_AT_CORNER);
}, 120_000);
