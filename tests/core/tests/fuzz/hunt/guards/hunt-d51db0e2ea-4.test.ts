// Guard for fuzz hunt bucket d51db0e2ea, fourth cause (the seed-24 rerun of
// 2026-12-11). A box united with a loft whose side is flat but whose rails
// are not parallel: the box's side cuts that loft side along a straight line
// across its rulings. The loft side's triangles split the line at each
// column where its (u, v) chord crossed it, off the line, and the box's flat
// side, which reads the same points, was bent: its triangles enclosed 0.0097
// less than the kernel's (correct) volume.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"box","root":true,"at":[2,3,0],"size":[2,1,3],"turn":0,"jitter":0},{"op":"loft","size":[2,4,6],"top":[1,0,1],"turn":3,"circle":false},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket d51db0e2ea (fourth cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d51db0e2ea", CASE);
}, 120_000);
