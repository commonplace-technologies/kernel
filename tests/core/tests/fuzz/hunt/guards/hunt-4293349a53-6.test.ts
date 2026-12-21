// Guard for fuzz hunt bucket 4293349a53, the case the seed-45 rerun on the
// first fix's branch hit (main fails it the same way). It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A unit box united with a thin cylinder whose axis runs along one of the
// box's edges and whose far end lies 1e-6 inside the box. The box's
// bottom meets the cylinder's wall 3e-7 below the wall's seam ruling.
// With the box as the first operand that corner kept the box's point, and
// the trimmed wall's loop, walked in (u, v), read it at u = 1 while it
// arrived at u = 0: the wall measured 1e-6 instead of a half pi, and the
// union lost two thirds of the cylinder's volume in that order only. A
// point on a closed band's seam ruling is now read on the side the walk
// comes from.
const CASE_PAST_SEAM_RULING: unknown = {"steps":[{"op":"cylinder","root":false,"at":[0,0,3],"radius":1,"height":2,"axis":1,"wedge":0,"jitter":3},{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"box","root":true,"at":[2,0,3],"size":[1,2,1],"turn":0,"jitter":0},{"op":"net","size":[1,1,1],"turn":0},{"op":"combine","kind":"unite","a":0,"b":44}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (corner a rounding past a wall's seam ruling)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_PAST_SEAM_RULING);
}, 120_000);
