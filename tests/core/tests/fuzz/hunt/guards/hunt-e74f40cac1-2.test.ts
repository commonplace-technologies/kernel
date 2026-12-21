// Guard for fuzz hunt bucket e74f40cac1, the case run 81 found after the bucket's earlier fixes.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two boxes, one side pushed a millionth past its neighbor's plane, then
// a third box united with them: the alias-class snap before the Boolean
// moved three corners of that side onto the class plane and held the
// fourth (its millionth-long edge), twisting the side.
const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [0, 1, 3], "size": [2, 1, 3], "turn": 0, "jitter": 0 },
        { "op": "box", "root": true, "at": [1, 0, 5], "size": [1, 3, 1], "turn": 0, "jitter": 0 },
        { "op": "push", "face": 0, "steps": -3, "reach": 1 },
        { "op": "push", "face": 459, "steps": 2, "reach": 3 },
        { "op": "box", "root": false, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket e74f40cac1 (run 81): combine paper: a new face is not paper", async () => {
    await expectCleanReplay("verbs/frame", "e74f40cac1", CASE);
}, 120_000);
