// Second guard for fuzz hunt bucket 75c2779e17: the shrunk case of the
// first guard turns its first revolve through 0°, which the revolve now
// refuses; this one turns it through 90°, so the profile rectangle of the
// second revolve still runs along the line where the box's bottom crosses
// the first revolve's end face, and the draw must refuse it, not throw.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":0,"width":1,"height":2,"degrees":90,"circle":false,"root":true,"at":[1,4]},{"op":"box","root":true,"at":[0,2,1],"size":[3,1,1],"turn":1,"jitter":0},{"op":"revolve","inner":0,"width":3,"height":1,"degrees":90,"circle":false,"root":true,"at":[0,4]}]};

it("hunt bucket 75c2779e17 (90° first revolve): revolve threw: legacy draw refused", async () => {
    await expectCleanReplay("verbs/revolve-push", "75c2779e17", CASE);
}, 120_000);
