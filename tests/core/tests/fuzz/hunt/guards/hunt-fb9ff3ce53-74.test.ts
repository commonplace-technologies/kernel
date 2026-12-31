// Guard for fuzz hunt bucket fb9ff3ce53, run 112 (seed 1432817628, case 77).
// It must replay clean.
// Refused in some frames and not others: a seam stub no longer than its band, one corner solved twice, was
// dropped as dividing nothing before the stub contraction could join its ends, and left an edge of no length.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                5,
                2
            ],
            "radius": 2,
            "height": 2,
            "axis": 1,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                4,
                1,
                6
            ],
            "radius": 6,
            "height": 1,
            "axis": 2,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "move",
            "solid": 46,
            "turn": 0,
            "by": [
                2,
                3,
                2
            ],
            "scale": true
        },
        {
            "op": "undo"
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 13,
            "b": 1
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                4,
                2
            ],
            "radius": 4,
            "height": 6,
            "axis": 1,
            "wedge": 1,
            "jitter": 3
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 60,
            "b": 4
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 26,
            "b": 5
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    -3,
                    1,
                    -2
                ]
            ],
            "circle": false
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a stub at a corner solved twice, dropped as dividing nothing)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
