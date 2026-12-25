// Guard for fuzz hunt bucket fb9ff3ce53, case 9 of the seed-92 rerun.
// It must replay clean.
// Two lofts on one base circle meet in a second conic through it, tangent
// where it crosses the circle. The march stopped 1.6e-5 short of the rim,
// the cut ended inside the wall and never divided it (unbalanced-seam). It
// ends on the rim now.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                6,
                2,
                5
            ],
            "size": [
                3,
                1,
                4
            ],
            "turn": 1,
            "jitter": 4
        },
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                2,
                1
            ],
            "size": [
                6,
                4,
                2
            ],
            "turn": 3,
            "jitter": 4
        },
        {
            "op": "push",
            "face": 14,
            "steps": -5,
            "reach": 2
        },
        {
            "op": "loft",
            "size": [
                1,
                1,
                1
            ],
            "top": [
                2,
                0,
                4
            ],
            "turn": 2,
            "circle": true
        },
        {
            "op": "push",
            "face": 390,
            "steps": -5,
            "reach": 2
        },
        {
            "op": "loft",
            "size": [
                3,
                4,
                6
            ],
            "top": [
                -1,
                -2,
                1
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "loft",
            "size": [
                3,
                1,
                6
            ],
            "top": [
                2,
                2,
                3
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "skin",
            "a": 90,
            "b": 232
        },
        {
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    -1,
                    -3,
                    -1
                ],
                [
                    -3,
                    1,
                    -1
                ]
            ],
            "circle": true
        },
        {
            "op": "imprint",
            "a": 277,
            "b": 258
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 12,
            "b": 47
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (two lofts on one base circle)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
