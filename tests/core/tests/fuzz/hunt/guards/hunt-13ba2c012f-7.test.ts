// Guard for fuzz hunt bucket 13ba2c012f (seventh case): the case the fuzz hunt hit when it reopened the
// bucket on 2026-12-30, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 13ba2c012f -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [0, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [0, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "sweep", "size": 1, "path": [[2, -1, 0], [-1, 1, 0]], "circle": false },
        { "op": "imprint", "a": 56, "b": 203 }
    ]
};

it("hunt bucket 13ba2c012f (seventh case): imprint postcondition-refused: imprint/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "13ba2c012f", CASE);
}, 120_000);
