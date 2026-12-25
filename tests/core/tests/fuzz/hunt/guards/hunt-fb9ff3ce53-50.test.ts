// Guard for fuzz hunt bucket fb9ff3ce53, case 6 of the seed-92 rerun.
// It must replay clean.
// Refused at the imprint (no exact form for a curve) in one frame; it
// replays clean since the march no longer steps onto a curve beside the
// one it traces.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                1,
                4
            ],
            "radius": 2,
            "height": 1,
            "axis": 1,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "box",
            "root": true,
            "at": [
                4,
                0,
                0
            ],
            "size": [
                2,
                1,
                3
            ],
            "turn": 0,
            "jitter": 3
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 5,
            "height": 4,
            "degrees": 360,
            "circle": true
        },
        {
            "op": "loft",
            "size": [
                1,
                4,
                5
            ],
            "top": [
                1,
                2,
                3
            ],
            "turn": 1,
            "circle": true
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    -2,
                    1,
                    3
                ],
                [
                    -2,
                    -2,
                    0
                ],
                [
                    -1,
                    -1,
                    2
                ]
            ],
            "circle": true
        },
        {
            "op": "skin",
            "a": 112,
            "b": 394
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                3,
                2
            ],
            "radius": 3,
            "height": 4,
            "axis": 1,
            "wedge": 1,
            "jitter": 3
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 46,
            "b": 56
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a march stepping onto a curve beside it, first case)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
