// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 745785127, case 33).
// It must replay clean.
// Refused in some frames and orders and not others: a cone's rim tangent to two sides of a loft's foot at
// the loft's corners. The curve where the cone's wall meets a twisted side was stopped short of the corner
// (no chart, or a cut ending inside the wall), and a curve leaving the rim tangent to it there was read as
// crossing it twice, 3.4e-6 apart, which left a sliver no edge partnered.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                5,
                1
            ],
            "radius": 6,
            "height": 2,
            "axis": 0,
            "wedge": 2,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                5,
                5,
                5
            ],
            "radius": 1,
            "height": 4,
            "axis": 2,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "loft",
            "size": [
                4,
                2,
                6
            ],
            "top": [
                0,
                -1,
                3
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                1,
                5
            ],
            "size": [
                6,
                4,
                1
            ],
            "turn": 2,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                4,
                5,
                4
            ],
            "size": [
                4,
                5,
                2
            ],
            "turn": 1,
            "jitter": 1
        },
        {
            "op": "loft",
            "size": [
                2,
                2,
                1
            ],
            "top": [
                1,
                2,
                1
            ],
            "turn": 2,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 35,
            "b": 10
        },
        {
            "op": "imprint",
            "a": 192,
            "b": 68
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                4,
                1,
                3
            ],
            "radius": 3,
            "height": 4,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 212,
            "steps": 3,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 36,
            "b": 33
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cone rim touching a loft foot at its corners)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
