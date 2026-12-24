// Guard for fuzz hunt bucket 13ba2c012f (sixth cause), found by the seed-92 hunt rerun of the fifth.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 13ba2c012f -->
// A Skin from a box's vertical edge to the top edge of a second box, turned and jittered: the ruling where
// the vertical rail reaches the top's height lies in the top's plane. Imprinting the first box's side with
// the top split the top edge (the Skin's rail) at a point on it, but the rail pair's projection stopped at
// that ruling, a local minimum 4.3e-6 off the surface, so validator rule 21 read the new vertex off the
// Skin and the gate rolled the imprint back. The projection now also searches along each rail
// (`RailPairProjectOntoRail.test.ts`).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [4, 0, 1], "size": [1, 1, 5], "turn": 0, "jitter": 0 },
        { "op": "box", "root": true, "at": [4, 0, 2], "size": [6, 1, 1], "turn": 1, "jitter": 4 },
        { "op": "skin", "a": 700, "b": 908 },
        { "op": "imprint", "a": 2, "b": 478 }
    ]
};

it("hunt bucket 13ba2c012f (sixth cause): imprint postcondition-refused: imprint/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "13ba2c012f", CASE);
}, 120_000);
