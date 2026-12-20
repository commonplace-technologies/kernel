// Guard for fuzz hunt bucket 4595b52b2b (run 73 recurrence), from the case scripts/fuzz-hunt/triage.mjs reported.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 4595b52b2b -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"revolve","inner":1,"width":1,"height":6,"degrees":180,"circle":false,"root":true,"at":[3,0]},{"op":"box","root":true,"at":[4,2,6],"size":[1,1,1],"turn":2,"jitter":3},{"op":"box","root":true,"at":[2,2,2],"size":[2,1,5],"turn":0,"jitter":4},{"op":"push","face":6,"steps":1,"reach":0,"near":false}]};

it("hunt bucket 4595b52b2b: push paper: a paper face became not paper: trimmed-rail none", async () => {
    await expectCleanReplay("verbs/revolve-push", "4595b52b2b", CASE);
}, 120_000);
