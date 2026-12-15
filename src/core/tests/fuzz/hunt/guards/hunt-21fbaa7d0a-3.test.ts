// Guard for fuzz hunt bucket 21fbaa7d0a, third case: the case fuzz hunt
// run 51 (seed 51, target verbs/frame) hit, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 21fbaa7d0a -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [5, 3, 0], "size": [1, 2, 2], "turn": 3, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [2, 2, 6], "radius": 6, "height": 2, "axis": 1, "wedge": 0, "jitter": 3 },
        { "op": "revolve", "inner": 3, "width": 5, "height": 4, "degrees": 360, "circle": true },
        { "op": "combine", "kind": "subtract", "a": 53, "b": 58 },
        { "op": "push", "face": 8, "steps": -5, "reach": 2 },
        { "op": "combine", "kind": "subtract", "a": 60, "b": 47 },
        { "op": "cylinder", "root": false, "at": [4, 1, 6], "radius": 1, "height": 2, "axis": 0, "wedge": 0, "jitter": 2 },
        { "op": "combine", "kind": "subtract", "a": 49, "b": 31 },
        { "op": "imprint", "a": 22, "b": 327 },
        { "op": "push", "face": 258, "steps": -2, "reach": 2 },
        { "op": "move", "solid": 49, "turn": 1, "by": [4, 1, -3], "scale": false },
        { "op": "combine", "kind": "intersect", "a": 43, "b": 38 }
    ]
};

it("hunt bucket 21fbaa7d0a (3): combine postcondition-refused: combine/postcondition-refused", async () => {
    await expectCleanReplay("verbs/frame", "21fbaa7d0a", CASE);
}, 300_000);
