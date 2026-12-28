// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 69095926, case 26).
// It must replay clean.
// Refused in one frame: a cut ending a hair past one surface's edge was charted with its end node on
// that edge and on the other surface, 1.4e-8 apart, and the imprint failed the node check.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                1,
                5
            ],
            "radius": 3,
            "height": 3,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                5,
                0,
                0
            ],
            "radius": 1,
            "height": 5,
            "axis": 0,
            "wedge": 3,
            "jitter": 3
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 6,
            "height": 2,
            "degrees": 270,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 5,
            "b": 8
        },
        {
            "op": "sweep",
            "size": 1,
            "path": [
                [
                    -2,
                    -2,
                    2
                ],
                [
                    -1,
                    -1,
                    3
                ],
                [
                    2,
                    1,
                    -1
                ]
            ],
            "circle": true
        },
        {
            "op": "fold",
            "size": [
                5,
                5,
                0
            ],
            "crease": 4,
            "degrees": 90
        },
        {
            "op": "sweep",
            "size": 1,
            "path": [
                [
                    -2,
                    1,
                    3
                ],
                [
                    1,
                    -2,
                    -1
                ],
                [
                    3,
                    3,
                    -2
                ]
            ],
            "circle": true
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 62,
            "b": 29
        },
        {
            "op": "undo"
        },
        {
            "op": "push",
            "face": 290,
            "steps": 5,
            "reach": 0
        },
        {
            "op": "push",
            "face": 72,
            "steps": -1,
            "reach": 3
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut ending past a surface edge)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
