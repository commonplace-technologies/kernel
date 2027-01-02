// Guard for fuzz hunt bucket 0490a8b96f.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 0490a8b96f -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [0, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 1, "jitter": 0 },
        { "op": "erase", "what": -1, "index": 770 },
        { "op": "fillet", "edge": 4, "radius": 1, "corner": true, "other": 0 }
    ]
};

it("hunt bucket 0490a8b96f: fillet postcondition-refused: fillet/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "0490a8b96f", CASE);
}, 120_000);
