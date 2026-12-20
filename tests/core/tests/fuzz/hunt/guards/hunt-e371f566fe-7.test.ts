// Guard for fuzz hunt bucket e371f566fe (run 78 case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                1,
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
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                0,
                1
            ],
            "radius": 1,
            "height": 1,
            "axis": 0,
            "wedge": 2,
            "jitter": 0
        },
        {
            "op": "loft",
            "size": [
                1,
                0,
                0
            ],
            "top": [
                1,
                0,
                2
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "skin",
            "a": 174,
            "b": 967
        },
        {
            "op": "push",
            "face": 89,
            "steps": -1,
            "reach": 0
        },
        {
            "op": "skin",
            "a": 987,
            "b": 0
        }
    ]
};

it("hunt bucket e371f566fe (run 78): skin postcondition-refused: skin/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE);
}, 120_000);
