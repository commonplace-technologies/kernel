// Guard for fuzz hunt bucket 4293349a53: the case hunt run 33 hit on main,
// shrunk on that run's shards. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Jittered cylinders united, pushed and intersected: one operand keeps a step
// 7e-7 wide on the other's flat face. The exact engine refuses; the fallback's
// soup closed with the operands one way round and not the other, or moved.
// The step is now contracted (it is under the weld) and the exact engine
// answers in every frame.
const CASE_SUB_TOLERANCE_STEP: unknown = {"steps":[{"op":"cylinder","root":false,"at":[1,2,1],"radius":6,"height":4,"axis":0,"wedge":3,"jitter":0},{"op":"cylinder","root":false,"at":[1,0,0],"radius":5,"height":6,"axis":2,"wedge":1,"jitter":3},{"op":"fold","size":[5,5,0],"crease":0,"degrees":150},{"op":"push","face":312,"steps":-2,"reach":0},{"op":"combine","kind":"unite","a":60,"b":4},{"op":"net","size":[5,1,4],"turn":3},{"op":"push","face":314,"steps":4,"reach":1},{"op":"combine","kind":"unite","a":17,"b":4},{"op":"push","face":451,"steps":-4,"reach":2},{"op":"combine","kind":"intersect","a":33,"b":32}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (sub-tolerance step)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_SUB_TOLERANCE_STEP);
}, 120_000);
