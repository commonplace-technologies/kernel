// Guard for fuzz hunt bucket d51db0e2ea, ninth cause (run 73, verbs/random).
// A cylinder lying along x is united with a box standing 1e-6 off its
// caps, one corner of the box's base inside the cylinder. The exact engine
// leaves each cap a flat face of four corners and two arcs, whose corners
// alone enclose no area. The plane `SharedRimPoint.ts` read for a flat
// face came from its corners only, so the cap's plane was a radian off,
// and the cap's two straight edges beside the flat piece across them were
// read as a diagonal: the kernel's volume was 0.27% under the solid's.
// A flat face's plane is now read from its loop with its curves in.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"cylinder","root":false,"at":[0,1,0],"radius":4,"height":1,"axis":1,"wedge":0,"jitter":0},{"op":"box","root":false,"at":[0,2,1],"size":[1,1,4],"turn":0,"jitter":3},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket d51db0e2ea (ninth cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d51db0e2ea", CASE);
}, 120_000);
