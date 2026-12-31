// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 1040936558, case 59).
// It must replay clean.
// Refused in some frames and not others: a section curve leaving a face's edge tangent to it at a corner
// was read as crossing that edge twice, a lens apart.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                2,
                1
            ],
            "size": [
                2,
                1,
                3
            ],
            "turn": 3,
            "jitter": 2
        },
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                5,
                2,
                6
            ],
            "turn": 3,
            "jitter": 1
        },
        {
            "op": "loft",
            "size": [
                2,
                4,
                2
            ],
            "top": [
                -2,
                1,
                3
            ],
            "turn": 2,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 41,
            "b": 29
        },
        {
            "op": "loft",
            "size": [
                2,
                1,
                1
            ],
            "top": [
                -2,
                -2,
                1
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 56,
            "b": 21
        },
        {
            "op": "skin",
            "a": 56,
            "b": 458
        },
        {
            "op": "skin",
            "a": 419,
            "b": 101
        },
        {
            "op": "sweep",
            "size": 1,
            "path": [
                [
                    3,
                    0,
                    -2
                ],
                [
                    -2,
                    0,
                    3
                ]
            ],
            "circle": true
        },
        {
            "op": "box",
            "root": false,
            "at": [
                3,
                4,
                4
            ],
            "size": [
                1,
                3,
                5
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "box",
            "root": true,
            "at": [
                6,
                1,
                2
            ],
            "size": [
                4,
                6,
                3
            ],
            "turn": 1,
            "jitter": 1
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 22,
            "b": 26
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a curve leaving an edge tangent to it, read as crossing it twice)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
