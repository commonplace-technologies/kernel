// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 1946514080, case 51).
// It must replay clean.
// Refused in some frames and not others: an oblique cone whose top rim touches a cylinder's cap rim
// from inside, in one plane. The cut leaving the touch point along the rim was sorted into the cap's
// sector at the rim, and the cone's side kept a corner of zero angle there that the validator read
// differently in each frame.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                5,
                2,
                2
            ],
            "size": [
                6,
                6,
                3
            ],
            "turn": 1,
            "jitter": 4
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                0,
                0
            ],
            "radius": 4,
            "height": 2,
            "axis": 0,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "loft",
            "size": [
                2,
                3,
                3
            ],
            "top": [
                0,
                2,
                4
            ],
            "turn": 3,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 54,
            "b": 61
        },
        {
            "op": "push",
            "face": 88,
            "steps": -5,
            "reach": 2
        },
        {
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    0,
                    -3,
                    0
                ],
                [
                    1,
                    -1,
                    1
                ],
                [
                    3,
                    3,
                    0
                ]
            ],
            "circle": false
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 59,
            "b": 52
        },
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                2,
                5
            ],
            "size": [
                2,
                3,
                4
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "fold",
            "size": [
                2,
                3,
                0
            ],
            "crease": 3,
            "degrees": -180
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 36,
            "b": 29
        },
        {
            "op": "push",
            "face": 319,
            "steps": -6,
            "reach": 3
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cone's rim touching a cylinder's cap rim from inside)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
