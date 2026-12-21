// Guard for fuzz hunt bucket 13ba2c012f (third cause), the case the hunt's triage printed in run 81.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 13ba2c012f -->
// A square swept along a path that turns back on itself is kept crossing itself (ADR-108 Layer 4): two
// of its walls lie on each other in one plane. Imprinting them cut each outline into the other, which
// left two faces of the one shell on one region, and the postcondition gate (rule 36) rolled it back.
// No division of the two is valid; the imprint now refuses first, typed (`faces-overlap`).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "cylinder", "root": true, "at": [0, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 1, "jitter": 0 },
        { "op": "sweep", "size": 2, "path": [[0, 1, -3], [0, -2, 2], [0, 0, 2]], "circle": false },
        { "op": "box", "root": false, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "imprint", "a": 202, "b": 471 }
    ]
};

it("hunt bucket 13ba2c012f (third cause): imprint postcondition-refused: imprint/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "13ba2c012f", CASE);
}, 120_000);
