// Ninth guard file for fuzz hunt bucket 2af00a2824 (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket in run 81. Two boxes, one 3e-4 above
// the other, are united (they stay two shells), and the lower box's top is given a wall up
// through the box above. The wall's slab was left overlapping that box in one mesh, so the mesh bounded
// the overlap twice and the next Unite's result looked to have lost volume. A wall that runs into
// another solid of the mesh now joins it, as a push and a face-set move do (decision 2026-11-25).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": false, "at": [0, 0, 1], "size": [1, 1, 1], "turn": 0, "jitter": 4 },
        { "op": "box", "root": false, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "combine", "kind": "unite", "a": 1, "b": 0 },
        { "op": "offset", "mode": "wall", "face": 10, "steps": 1, "reach": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket 2af00a2824 (ninth cause): combine volume: unite volume out of bounds", async () => {
    await expectCleanReplay("verbs/random", "2af00a2824", CASE);
}, 120_000);
