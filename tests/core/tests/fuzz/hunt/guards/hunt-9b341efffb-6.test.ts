// Guard 6 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its fixes; this
// case, rebuilt from run 24's batches (shard 1, round 1, case 18), is a further cause:
// a rectangle crossing a revolve's wall closed a fin on the wall's ruling; the second closing-sheet
// pass then laid a face round the fin, over it and through the solid (b1 negative).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":1,"width":1,"height":5,"degrees":90,"circle":false,"root":true,"at":[5,4]},{"op":"revolve","inner":0,"width":4,"height":4,"degrees":360,"circle":false,"root":true,"at":[4,5]}]};

it("hunt bucket 9b341efffb (6): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE);
}, 120_000);
