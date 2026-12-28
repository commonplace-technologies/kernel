// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 1434233637, case 60).
// It must replay clean.
// Refused in the moved frame: a box side cut a cone loft along a circle ending on the box edge,
// which grazes the cone; the cut was sliced at a point that was already a node of its trace, and
// the node kept twice made the curve stand still there, so the two parts ended the cut 3e-5 apart.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                6,
                6
            ],
            "radius": 1,
            "height": 2,
            "axis": 2,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "box",
            "root": true,
            "at": [
                1,
                0,
                0
            ],
            "size": [
                6,
                3,
                1
            ],
            "turn": 0,
            "jitter": 2
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 42,
            "steps": -3,
            "reach": 0
        },
        {
            "op": "net",
            "size": [
                6,
                1,
                3
            ],
            "turn": 3
        },
        {
            "op": "loft",
            "size": [
                2,
                4,
                2
            ],
            "top": [
                2,
                0,
                3
            ],
            "turn": 3,
            "circle": true
        },
        {
            "op": "push",
            "face": 62,
            "steps": -6,
            "reach": 3
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 38,
            "b": 50
        },
        {
            "op": "push",
            "face": 95,
            "steps": 4,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 44,
            "b": 55
        },
        {
            "op": "box",
            "root": true,
            "at": [
                4,
                6,
                3
            ],
            "size": [
                5,
                4,
                2
            ],
            "turn": 0,
            "jitter": 4
        },
        {
            "op": "net",
            "size": [
                5,
                2,
                6
            ],
            "turn": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut sliced at its own node)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
