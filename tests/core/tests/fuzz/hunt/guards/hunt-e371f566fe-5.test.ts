// Guard for fuzz hunt bucket e371f566fe, its sixth cause (run 45,
// verbs/random): Skin from a wire standing on a flat square's outline to
// the square's far side laid a ruling across the square from the wire's
// foot; the square's loop turned up the wire there and the gate refused it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE_FOUND: unknown = {"steps":[{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"sweep","size":2,"path":[[0,1,0],[0,0,-2]],"circle":false},{"op":"skin","a":1022,"b":1}]};

it("hunt bucket e371f566fe, sixth cause: the run-45 case as found", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_FOUND);
}, 240_000);

// The same case before shrinking, found by replaying seed 45's
// verbs/random Skin cases on main (shard 5, round 15), cut at its Skin.
const CASE_UNSHRUNK: unknown = {"steps":[{"op":"box","root":false,"at":[6,0,1],"size":[3,5,6],"turn":3,"jitter":0},{"op":"box","root":false,"at":[0,2,4],"size":[2,2,3],"turn":0,"jitter":4},{"op":"combine","kind":"subtract","a":34,"b":54},{"op":"sweep","size":2,"path":[[0,1,1],[0,0,-3]],"circle":false},{"op":"skin","a":1022,"b":757}]};

it("hunt bucket e371f566fe, sixth cause: the seed-45 replay case (shard 5, round 15)", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_UNSHRUNK);
}, 240_000);
