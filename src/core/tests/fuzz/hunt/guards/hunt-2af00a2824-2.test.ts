// Second guard for fuzz hunt bucket 2af00a2824 (the bucket came back after its first fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the smallest one the hunt posted when it reopened the issue; the fix flipped it to `it`.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": false, "at": [1, 0, 0], "size": [1, 1, 1], "turn": 1, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [1, 0, 0], "radius": 1, "height": 1, "axis": 2, "wedge": 0, "jitter": 0 },
        { "op": "combine", "kind": "intersect", "a": 0, "b": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket 2af00a2824 (second case): combine volume: unite volume out of bounds", async () => {
    await expectCleanReplay("verbs/random", "2af00a2824", CASE);
}, 120_000);
