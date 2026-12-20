// Guard 3 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its first fix;
// this case, rebuilt from run 21's batches, is a further cause:
// a rectangle in a plane tangent to a half cylinder along a ruling: its sides were read as lying in the cut (trimmed-rail) wall.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":0,"width":1,"height":5,"degrees":180,"circle":false,"root":true,"at":[5,1]},{"op":"revolve","inner":0,"width":1,"height":2,"degrees":180,"circle":false,"root":true,"at":[5,2]}]};

it("hunt bucket 9b341efffb (3): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE);
}, 120_000);
