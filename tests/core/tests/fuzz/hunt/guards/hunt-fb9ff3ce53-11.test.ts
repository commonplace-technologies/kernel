// Guard for fuzz hunt bucket fb9ff3ce53, the smallest case run 73 hit on
// main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box whose corner edge pokes 7e-7 past a three-quarter cylinder's end,
// less the cylinder, then intersected with the same cylinder: the cut
// leaves edges 2e-6 to 5e-6 long, cut at the joint weld (2.8e-6), whose
// corners lie up to that weld apart. The intersection welded at a quarter
// of the shortest (1.2e-6) for them, paired none of the seams there in any
// frame, and the fallback answered empty in place, failed moved. A refusal
// at such a weld is tried again at the joint weld: empty in every frame.
const CASE_RUN73: unknown = {"steps":[{"op":"box","root":false,"at":[0,0,0],"size":[4,1,2],"turn":1,"jitter":3},{"op":"cylinder","root":false,"at":[2,2,0],"radius":3,"height":2,"axis":2,"wedge":1,"jitter":0},{"op":"combine","kind":"subtract","a":0,"b":0},{"op":"combine","kind":"intersect","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (run 73)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_RUN73);
}, 120_000);
