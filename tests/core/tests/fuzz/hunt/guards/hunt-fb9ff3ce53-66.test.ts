// Guard for fuzz hunt bucket fb9ff3ce53, run 107 (seed 1706050081, case 46).
// It must replay clean.
// Refused in some frames and not others: a box cut from half a rod, two of the box's upright faces
// meeting the rod's wall at one point of its side. Both cuts leave that point straight up the wall;
// ordered there by their tangent alone, the cut laid first fell in the sector of the piece the second
// split off, and the wall was left undivided (imprint:invalid) in one frame.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                2,
                1
            ],
            "size": [
                5,
                1,
                6
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                3,
                4
            ],
            "radius": 2,
            "height": 6,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 47,
            "b": 49
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 55,
            "b": 36
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 25,
            "b": 32
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    -3,
                    2,
                    -3
                ],
                [
                    1,
                    3,
                    -3
                ]
            ],
            "circle": true
        },
        {
            "op": "skin",
            "a": 101,
            "b": 147
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (two cuts leaving a rod's side along one tangent)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
