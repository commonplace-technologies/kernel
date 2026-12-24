// Guard for fuzz hunt bucket 13ba2c012f (fifth cause), the run-92 case.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 13ba2c012f -->
// A box jittered 7e-7 off a cylinder wedge's vertical edge: the circle where the wedge's wall meets the box's
// top ends on that edge, 7e-7 short of the box's top edge, and the imprint matched the end to the top edge
// there. The flat face's cut through its plane (plan 080 P5) took the vertex but kept the arc's own end, so
// the arc missed its vertex past validator rule 31's band and the gate rolled the imprint back. The arc is
// now put onto its vertices as the cuts one by one put it (`arcOntoEnds`): the miss, within the band,
// becomes the vertex's tolerance (ADR-126 D8).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": true, "at": [4, 1, 0], "radius": 6, "height": 2, "axis": 0, "wedge": 1, "jitter": 0 },
        { "op": "box", "root": true, "at": [3, 3, 0], "size": [2, 1, 1], "turn": 0, "jitter": 3 },
        { "op": "imprint", "a": 154, "b": 200 }
    ]
};

it("hunt bucket 13ba2c012f (fifth cause): imprint postcondition-refused: imprint/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "13ba2c012f", CASE);
}, 120_000);
