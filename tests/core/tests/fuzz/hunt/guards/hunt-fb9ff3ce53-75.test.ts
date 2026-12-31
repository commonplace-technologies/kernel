// Guard for fuzz hunt bucket fb9ff3ce53, run 112 (seed 1496526814, case 91).
// It must replay clean.
// Refused in some frames and not others: a rod touching a cylinder from inside, at a point on the rod's flat side,
// where the curves through that point were solved there on one operand and a hair along that side on the other.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                1,
                2
            ],
            "radius": 3,
            "height": 6,
            "axis": 1,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                6,
                0,
                1
            ],
            "radius": 1,
            "height": 4,
            "axis": 0,
            "wedge": 3,
            "jitter": 2
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 80,
            "steps": 2,
            "reach": 2
        },
        {
            "op": "push",
            "face": 444,
            "steps": 4,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 13,
            "b": 45
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 2,
            "steps": 3,
            "reach": 0
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 151,
            "steps": 0,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 18,
            "b": 7
        },
        {
            "op": "undo"
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 47,
            "b": 51
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a tangent crossing solved at two points, one on each operand)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
