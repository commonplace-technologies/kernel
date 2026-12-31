// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 2099347301, case 78).
// It must replay clean.
// Refused in some frames and not others: two cuts of a cylinder's wall leaving its rim tangent to it, where the rim
// touches a loft's foot, were placed on the flat end's side, so the wall was left undivided.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                3,
                0
            ],
            "size": [
                4,
                5,
                6
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                0,
                2
            ],
            "size": [
                6,
                5,
                1
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                6,
                4,
                5
            ],
            "size": [
                2,
                1,
                4
            ],
            "turn": 2,
            "jitter": 4
        },
        {
            "op": "push",
            "face": 376,
            "steps": -1,
            "reach": 1
        },
        {
            "op": "loft",
            "size": [
                4,
                2,
                5
            ],
            "top": [
                -2,
                1,
                4
            ],
            "turn": 2,
            "circle": true
        },
        {
            "op": "push",
            "face": 508,
            "steps": 3,
            "reach": 1
        },
        {
            "op": "loft",
            "size": [
                3,
                6,
                2
            ],
            "top": [
                0,
                2,
                1
            ],
            "turn": 1,
            "circle": false
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    -3,
                    3,
                    3
                ]
            ],
            "circle": false
        },
        {
            "op": "push",
            "face": 164,
            "steps": -6,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 1,
            "b": 46
        },
        {
            "op": "fold",
            "size": [
                2,
                1,
                0
            ],
            "crease": 2,
            "degrees": 150
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (cuts leaving a rim tangent to it, placed on the flat end)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
