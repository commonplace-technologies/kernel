// Guard 8 for fuzz hunt bucket 9b341efffb (a revolve's profile drawn
// against another revolve). The bucket came back after its fixes; these two
// cases, from a variant sweep around another revolve bucket, are a further cause:
// a rectangle drawn beside a revolve's start cap, its bottom along the top edge
// of a flat sheet left there, is drawn again as a sheet from its template; its
// bottom side leaves the corner on the sheet's edge in the same direction as that
// edge, and the ring placed it on the wrong side of the edge, so the face's
// loop ran on along the other sheet's edges.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE_A: unknown = {"steps":[{"op":"revolve","inner":3,"width":2,"height":1,"degrees":90,"circle":false,"root":true,"at":[-1,3]},{"op":"revolve","inner":2,"width":3,"height":-1,"degrees":0,"circle":false,"root":true,"at":[1,3]},{"op":"revolve","inner":3,"width":1,"height":1,"degrees":1,"circle":false,"root":true,"at":[1,3]}]};

const CASE_B: unknown = {"steps":[{"op":"revolve","inner":2,"width":2,"height":1,"degrees":45,"circle":false,"root":true,"at":[0,3]},{"op":"revolve","inner":1,"width":1,"height":-1,"degrees":0,"circle":false,"root":true,"at":[1,3]},{"op":"revolve","inner":3,"width":1,"height":-1,"degrees":30,"circle":false,"root":true,"at":[0,3]}]};

it("hunt bucket 9b341efffb (8a): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE_A);
}, 120_000);

it("hunt bucket 9b341efffb (8b): revolve postcondition-refused: revolve/postcondition-refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "9b341efffb", CASE_B);
}, 120_000);
