// Guard for fuzz hunt bucket e371f566fe (run 78 case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                1,
                1,
                1
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "mirror",
            "solid": 0,
            "axis": 2,
            "by": [
                0,
                0,
                0
            ],
            "copy": true,
            "gap": 0
        },
        {
            "op": "skin",
            "a": 0,
            "b": 104
        }
    ]
};

it("hunt bucket e371f566fe: skin postcondition-refused: skin/postcondition-refused (run 115)", async () => {
    await expectCleanReplay("verbs/frame", "e371f566fe", CASE);
}, 120_000);
