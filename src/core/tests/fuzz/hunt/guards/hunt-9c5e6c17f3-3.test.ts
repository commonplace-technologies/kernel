// Guard for fuzz hunt bucket 9c5e6c17f3 (run 78 case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9c5e6c17f3 -->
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
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                0,
                0
            ],
            "radius": 1,
            "height": 1,
            "axis": 0,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 1,
            "height": 4,
            "degrees": 269,
            "circle": false
        },
        {
            "op": "skin",
            "a": 584,
            "b": 676
        },
        {
            "op": "move",
            "solid": 1,
            "turn": 0,
            "by": [
                0,
                2,
                0
            ],
            "scale": false
        }
    ]
};

it("hunt bucket 9c5e6c17f3 (run 78): move postcondition-refused: move/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "9c5e6c17f3", CASE);
}, 120_000);
