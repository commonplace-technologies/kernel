// Guard for fuzz hunt bucket 9c5e6c17f3 (second cause, run 57 case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9c5e6c17f3 -->
// The test fails if the case still fails, in this bucket or another.
// The subtract's seam node was left at the edge of the on-surface band (the seam
// ruling's point was lost to a kept curve point overwritten in place); the band
// shrank when the Move turned the part, and the Move refused.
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
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    2,
                    1,
                    -3
                ]
            ],
            "circle": false
        },
        {
            "op": "loft",
            "size": [
                3,
                0,
                1
            ],
            "top": [
                2,
                1,
                0
            ],
            "turn": 0,
            "circle": true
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
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 1,
            "b": 10
        },
        {
            "op": "move",
            "solid": 17,
            "turn": 1,
            "by": [
                0,
                0,
                0
            ],
            "scale": false
        }
    ]
};

it("hunt bucket 9c5e6c17f3: move postcondition-refused: move/postcondition-refused (2)", async () => {
    await expectCleanReplay("verbs/random", "9c5e6c17f3", CASE);
}, 120_000);
