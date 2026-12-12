// Third guard for fuzz hunt bucket 2af00a2824 (the bucket came back after its second fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket on run 33; the fix flipped it to `it`.
// A quarter cylinder lies 1e-6 inside the end cap of a larger cylinder, its top edge 3e-7 off the
// larger wall: the cap's circle, cut on the quarter's side, ended on the wall 3e-7 below the corner
// the imprint matched it to, and the exact Boolean refused (validator rule 26).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [4, 4, 2], "radius": 1, "height": 1, "axis": 0, "wedge": 2, "jitter": 3 },
        { "op": "cylinder", "root": false, "at": [4, 4, 0], "radius": 6, "height": 1, "axis": 1, "wedge": 0, "jitter": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket 2af00a2824 (third case): combine volume: unite volume out of bounds", async () => {
    await expectCleanReplay("verbs/random", "2af00a2824", CASE);
}, 120_000);
