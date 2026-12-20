// Guard for fuzz hunt bucket d51db0e2ea, eleventh case: the case fuzz hunt
// run 78 (seed 78, target verbs/random) hit, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [4, 6, 0], "radius": 2, "height": 1, "axis": 0, "wedge": 1, "jitter": 3 },
        { "op": "box", "root": false, "at": [4, 6, 0], "size": [1, 2, 3], "turn": 1, "jitter": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket d51db0e2ea (run 78): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d51db0e2ea", CASE);
}, 120_000);
