// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 1711460806, case 4).
// It must replay clean.
// Refused in one frame: a box side met a twisted loft side (a quad between two straight rails) along
// one of its rails and a straight line v = const; the plane cut read that line as a trace with no
// exact edge.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                2,
                0
            ],
            "radius": 2,
            "height": 1,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "box",
            "root": true,
            "at": [
                1,
                5,
                1
            ],
            "size": [
                3,
                2,
                3
            ],
            "turn": 3,
            "jitter": 3
        },
        {
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    -1,
                    3,
                    2
                ],
                [
                    1,
                    2,
                    -2
                ],
                [
                    2,
                    0,
                    -1
                ]
            ],
            "circle": false
        },
        {
            "op": "net",
            "size": [
                3,
                3,
                6
            ],
            "turn": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 1,
            "b": 5
        },
        {
            "op": "loft",
            "size": [
                2,
                3,
                3
            ],
            "top": [
                -1,
                1,
                1
            ],
            "turn": 2,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 17,
            "b": 61
        },
        {
            "op": "loft",
            "size": [
                1,
                1,
                2
            ],
            "top": [
                -1,
                0,
                1
            ],
            "turn": 3,
            "circle": true
        },
        {
            "op": "offset",
            "mode": "move",
            "face": 115,
            "steps": -2,
            "reach": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a straight line of a twisted side read as a trace)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
