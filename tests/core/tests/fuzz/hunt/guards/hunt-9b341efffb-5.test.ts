// Guard 5 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its first fix;
// this case, rebuilt from run 21's batches, is a further cause:
// a rectangle corner 1e-6 beside a jittered cylinder's straight end edge: the edge was split off its line, off the curved wall.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":0,"width":3,"height":2,"degrees":180,"circle":false,"root":true,"at":[2,1]},{"op":"cylinder","root":true,"at":[5,5,4],"radius":6,"height":4,"axis":0,"wedge":3,"jitter":3},{"op":"revolve","inner":2,"width":5,"height":6,"degrees":270,"circle":false,"root":true,"at":[6,5]}]};

it("hunt bucket 9b341efffb (5): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE);
}, 120_000);
