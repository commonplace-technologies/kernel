// Guard for fuzz hunt bucket fb9ff3ce53, case 0 of the seed-92 rerun.
// It must replay clean.
// Refused at the imprint in one frame; it replays clean since the kernel
// reads a run of roots along a long, shallow touch as one touch.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                0,
                6
            ],
            "radius": 2,
            "height": 3,
            "axis": 2,
            "wedge": 3,
            "jitter": 1
        },
        {
            "op": "box",
            "root": true,
            "at": [
                1,
                1,
                4
            ],
            "size": [
                1,
                4,
                6
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "loft",
            "size": [
                3,
                1,
                6
            ],
            "top": [
                1,
                -1,
                4
            ],
            "turn": 1,
            "circle": true
        },
        {
            "op": "imprint",
            "a": 326,
            "b": 351
        },
        {
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    2,
                    2,
                    -1
                ],
                [
                    -3,
                    -2,
                    3
                ],
                [
                    1,
                    2,
                    -1
                ]
            ],
            "circle": false
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 15,
            "b": 60
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a curve touching a rim circle over a long stretch)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
