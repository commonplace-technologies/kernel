// Guard for fuzz hunt bucket d51db0e2ea, third cause (the run of 2026-12-11).
// A half-turn torus intersected with a cylinder leaves a sliver 3e-4 thick
// at the bottom of the torus tube. The kernel's volume was right; the
// triangles the check measures it against were cut on cells counted over
// the whole torus patch, under the render cap, so they stood 4e-6 off the
// surface at every chord budget and enclosed 1.3% less.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":1,"width":1,"height":6,"degrees":179,"circle":true,"root":true,"at":[4,0]},{"op":"cylinder","root":false,"at":[3,0,2],"radius":1,"height":3,"axis":2,"wedge":1,"jitter":4},{"op":"combine","kind":"intersect","a":0,"b":57}]};

it("hunt bucket d51db0e2ea (third cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/revolve-push", "d51db0e2ea", CASE);
}, 120_000);
