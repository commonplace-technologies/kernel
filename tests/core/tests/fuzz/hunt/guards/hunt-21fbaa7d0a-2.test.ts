// Guard for fuzz hunt bucket 21fbaa7d0a, second case: the case fuzz hunt
// run 39 (seed 39, target verbs/frame) hit, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 21fbaa7d0a -->
// The unite at step 3 was refused by validator rule 21 until the rail-pair
// projection held a clamped coordinate (an active-set Gauss–Newton step).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [2, 0, 1], "size": [3, 1, 3], "turn": 0, "jitter": 3 },
        { "op": "box", "root": true, "at": [6, 4, 0], "size": [2, 5, 3], "turn": 3, "jitter": 3 },
        { "op": "revolve", "inner": 2, "width": 3, "height": 3, "degrees": 360, "circle": true },
        { "op": "combine", "kind": "unite", "a": 19, "b": 18 },
        { "op": "offset", "mode": "inset", "face": 23, "steps": 3, "reach": 0 }
    ]
};

it("hunt bucket 21fbaa7d0a (2): combine postcondition-refused: combine/postcondition-refused", async () => {
    await expectCleanReplay("verbs/frame", "21fbaa7d0a", CASE);
}, 120_000);
