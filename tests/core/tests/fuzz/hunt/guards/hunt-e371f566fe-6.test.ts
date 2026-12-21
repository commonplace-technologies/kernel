// Guard for fuzz hunt bucket e371f566fe, its seventh cause (run 70,
// verbs/random): a box whose top corner lies on a cylinder wedge's
// straight edge, between that edge's ends; Skin from the wedge edge to
// the box's vertical edge ending there made a ruling lying back along the
// wedge edge, and the flat quad's loop ran back along itself (rule 43).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"box","root":true,"at":[4,1,2],"size":[1,1,1],"turn":1,"jitter":0},{"op":"cylinder","root":true,"at":[4,0,5],"radius":4,"height":2,"axis":2,"wedge":1,"jitter":0},{"op":"skin","a":811,"b":1016}]};

it("hunt bucket e371f566fe, seventh cause: the run-70 case", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE);
}, 240_000);
