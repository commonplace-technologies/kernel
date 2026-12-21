// Guard for fuzz hunt bucket e371f566fe, its fifth cause (seed-33 rerun,
// verbs/frame): Skin refused by rule 40 (zero-length edge).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if a case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE_FOUND: unknown = {"steps":[{"op":"box","root":true,"at":[2,2,0],"size":[1,1,1],"turn":0,"jitter":2},{"op":"cylinder","root":false,"at":[1,1,0],"radius":2,"height":1,"axis":1,"wedge":1,"jitter":2},{"op":"combine","kind":"unite","a":0,"b":0},{"op":"skin","a":5,"b":11}]};

it("hunt bucket e371f566fe, fifth cause: the seed-33 case as found", async () => {
    await expectCleanReplay("verbs/frame", "e371f566fe", CASE_FOUND);
}, 240_000);

// A second case in the bucket, found by replaying seed 33's verbs/frame
// Skin cases on main (shard 7, round 14), cut at its Skin.
const CASE_SHARD7: unknown = {"steps":[{"op":"box","root":true,"at":[2,2,0],"size":[3,3,5],"turn":1,"jitter":2},{"op":"cylinder","root":false,"at":[2,1,5],"radius":2,"height":5,"axis":1,"wedge":3,"jitter":2},{"op":"combine","kind":"unite","a":3,"b":4},{"op":"skin","a":5,"b":12}]};

it("hunt bucket e371f566fe, fifth cause: the seed-33 replay case (shard 7, round 14)", async () => {
    await expectCleanReplay("verbs/frame", "e371f566fe", CASE_SHARD7);
}, 240_000);
