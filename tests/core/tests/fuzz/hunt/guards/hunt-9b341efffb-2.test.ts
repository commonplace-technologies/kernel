// Guard 2 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its first fix;
// this case, rebuilt from run 21's batches, is a further cause:
// a rectangle touching a torus (rational Bézier patches) on two of its edges: its sides were read as lying in a patch face.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":0,"width":5,"height":4,"degrees":360,"circle":true,"root":true,"at":[4,1]},{"op":"revolve","inner":3,"width":4,"height":2,"degrees":270,"circle":false,"root":true,"at":[3,2]}]};

it("hunt bucket 9b341efffb (2): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE);
}, 120_000);
