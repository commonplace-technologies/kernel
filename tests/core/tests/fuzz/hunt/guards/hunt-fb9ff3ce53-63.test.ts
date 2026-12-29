// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 1822365628, case 52).
// It must replay clean.
// Refused in both frames, the faceted fallback answering in one: a pocket's lip resting along a wall
// the difference keeps left the touch line on the wall as a loose wire, and B could not be turned inside out.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                0,
                1
            ],
            "size": [
                6,
                6,
                5
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                6,
                4,
                4
            ],
            "radius": 2,
            "height": 5,
            "axis": 2,
            "wedge": 3,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 59,
            "b": 26
        },
        {
            "op": "imprint",
            "a": 387,
            "b": 80
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                3,
                3
            ],
            "size": [
                1,
                6,
                3
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 50,
            "b": 30
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 30,
            "b": 16
        },
        {
            "op": "push",
            "face": 51,
            "steps": 4,
            "reach": 1
        },
        {
            "op": "push",
            "face": 377,
            "steps": -2,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 15,
            "b": 8
        },
        {
            "op": "push",
            "face": 163,
            "steps": -1,
            "reach": 1
        },
        {
            "op": "sweep",
            "size": 1,
            "path": [
                [
                    -1,
                    0,
                    -1
                ],
                [
                    2,
                    2,
                    0
                ],
                [
                    2,
                    -3,
                    -2
                ]
            ],
            "circle": false
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a pocket lip resting on a kept wall)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
