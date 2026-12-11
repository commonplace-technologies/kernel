// Guard for fuzz hunt bucket d51db0e2ea, second cause (issue 125, run of 2026-12-09).
// A box's top lies in the plane of a cylinder's flat side, and the cylinder's
// wall touches the box's side along the top edge. The exact engine laid two
// overlapping straight cuts along one stretch of the top and refused
// (imprint:unpartnered); the BSP re-fit then closed a strip of the top to no
// width, leaving one face whose loop ran back along itself.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"box","root":false,"at":[1,0,0],"size":[4,2,5],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[2,1,5],"radius":6,"height":1,"axis":2,"wedge":3,"jitter":1},{"op":"cylinder","root":false,"at":[0,0,0],"radius":1,"height":1,"axis":0,"wedge":1,"jitter":0},{"op":"push","face":129,"steps":1,"reach":0},{"op":"combine","kind":"subtract","a":0,"b":0}]};

it("hunt bucket d51db0e2ea (second cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d51db0e2ea", CASE);
}, 120_000);
