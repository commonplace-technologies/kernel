// Third guard file for fuzz hunt bucket ed0be730ed (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: ed0be730ed -->
// The case is the one the hunt's triage printed for the bucket on run 57; the fix flipped it to `it`.
// A torus resting on a box's floor and touching its top, the circles it touches them along tangent
// to the box's side at its corner: the side's section of the torus hugs those circles for 3.4e-3,
// 2.8e-6 off them, inside the band. Cut in beside the torus's edge there, it left a face loop running
// out along one edge and back along the other (a spike of no width); the box holds one edge there,
// so the other had no partner (`imprint:unpartnered`), the unite and then the subtract fell to the
// BSP engine, and the faceted result was 0.5% short. The two edges are now zipped into one.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [1, 0, 1], "size": [3, 2, 3], "turn": 2, "jitter": 2 },
        { "op": "box", "root": true, "at": [0, 0, 0], "size": [4, 5, 2], "turn": 0, "jitter": 1 },
        { "op": "revolve", "inner": 2, "width": 4, "height": 2, "degrees": 270, "circle": true },
        { "op": "combine", "kind": "unite", "a": 63, "b": 1 },
        { "op": "combine", "kind": "subtract", "a": 49, "b": 45 },
        { "op": "revolve", "inner": 3, "width": 5, "height": 3, "degrees": 180, "circle": false }
    ]
};

it("hunt bucket ed0be730ed (run 57): combine volume: subtract volume out of bounds", async () => {
    await expectCleanReplay("verbs/random", "ed0be730ed", CASE);
}, 120_000);
