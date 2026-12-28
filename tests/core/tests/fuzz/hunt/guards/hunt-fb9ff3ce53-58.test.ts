// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 56086162, case 3).
// It must replay clean.
// Refused in the moved frame: a box side touching a cone loft's top rim at the rim's vertex; the
// section curve stands still at the touch, and the nearest-point search stopped there, 7e-6 short.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                3,
                2,
                1
            ],
            "size": [
                2,
                3,
                5
            ],
            "turn": 0,
            "jitter": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                6,
                0
            ],
            "size": [
                1,
                1,
                4
            ],
            "turn": 3,
            "jitter": 2
        },
        {
            "op": "undo"
        },
        {
            "op": "push",
            "face": 5,
            "steps": 0,
            "reach": 1
        },
        {
            "op": "loft",
            "size": [
                5,
                4,
                3
            ],
            "top": [
                0,
                2,
                3
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 4,
            "b": 60
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a section curve standing still where it touches a rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
