// Guard for fuzz hunt bucket 21fbaa7d0a, fourth case: the case fuzz hunt
// run 78 (seed 78, target verbs/random) hit, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 21fbaa7d0a -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": true, "at": [0, -1, 0], "radius": 1, "height": 4, "axis": 1, "wedge": 2, "jitter": 3 },
        { "op": "net", "size": [4, 2, 1], "turn": 1 },
        { "op": "combine", "kind": "unite", "a": 3, "b": 25 },
        { "op": "revolve", "inner": 0, "width": 5, "height": 3, "degrees": 180, "circle": true },
        { "op": "combine", "kind": "unite", "a": 23, "b": 52 }
    ]
};

it("hunt bucket 21fbaa7d0a (run 78): combine postcondition-refused: combine/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "21fbaa7d0a", CASE);
}, 120_000);
