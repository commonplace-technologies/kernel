// Guard 7 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its fixes; this
// case, rebuilt from run 24's batches (shard 4, round 1, case 7), is a further cause:
// a rectangle side crossing a torus seam that lies tangent on a revolve's floor: the floor's
// plane sync, drawing the next piece, wrote the ring at the seam corner from its wires alone.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":3,"width":3,"height":5,"degrees":90,"circle":false,"root":true,"at":[2,0]},{"op":"revolve","inner":3,"width":3,"height":2,"degrees":90,"circle":true,"root":true,"at":[2,0]},{"op":"revolve","inner":3,"width":1,"height":4,"degrees":270,"circle":false,"root":true,"at":[1,4]}]};

it("hunt bucket 9b341efffb (7): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE);
}, 120_000);
