// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 354306810, case 97).
// It must replay clean.
// Refused in some frames and not others: two cuts leaving a straight edge tangent to it, on either side of the
// vertex, were sorted by a rounding of the angle, so one fell in the other's wedge and its face was left undivided.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                1,
                0
            ],
            "size": [
                5,
                6,
                2
            ],
            "turn": 1,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                2,
                1
            ],
            "radius": 2,
            "height": 6,
            "axis": 2,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "box",
            "root": true,
            "at": [
                3,
                6,
                4
            ],
            "size": [
                2,
                3,
                2
            ],
            "turn": 2,
            "jitter": 3
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 55,
            "b": 34
        },
        {
            "op": "push",
            "face": 337,
            "steps": 4,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 25,
            "b": 28
        },
        {
            "op": "push",
            "face": 112,
            "steps": 0,
            "reach": 3
        },
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                6,
                1
            ],
            "size": [
                3,
                5,
                1
            ],
            "turn": 2,
            "jitter": 4
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 204,
            "steps": -4,
            "reach": 1
        },
        {
            "op": "offset",
            "mode": "move",
            "face": 134,
            "steps": 4,
            "reach": 2
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (two cuts tied with the sides of a straight wedge, sorted by a rounding)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
