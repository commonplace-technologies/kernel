// Guard 4 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its first fix;
// this case, rebuilt from run 21's batches, is a further cause:
// a rectangle touching a disc at one corner, then revolved: the disc's outside loop stayed threaded into the solid's and the vertex ring broke.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":0,"width":4,"height":4,"degrees":180,"circle":true,"root":true,"at":[2,0]},{"op":"revolve","inner":3,"width":4,"height":5,"degrees":180,"circle":false,"root":true,"at":[3,0]}]};

it("hunt bucket 9b341efffb (4): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE);
}, 120_000);
