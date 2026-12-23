// Guard for fuzz hunt bucket d51db0e2ea, twelfth case: the case fuzz hunt
// run 88 (seed 88, target verbs/frame) hit, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": false, "at": [0, 1, 0], "size": [2, 1, 1], "turn": 0, "jitter": 3 },
        { "op": "loft", "size": [2, 1, 1], "top": [0, -2, 2], "turn": 1, "circle": false },
        { "op": "combine", "kind": "intersect", "a": 0, "b": 0 }
    ]
};

it("hunt bucket d51db0e2ea (run 88): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/frame", "d51db0e2ea", CASE);
}, 120_000);
