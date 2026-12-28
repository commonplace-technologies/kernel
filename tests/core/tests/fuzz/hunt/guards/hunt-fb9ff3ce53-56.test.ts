// Guard for fuzz hunt bucket fb9ff3ce53, case 280140941:78 of hunt run 101.
// It must replay clean.
// Refused in the moved frame: the subtract's cut along an edge the part already had, on a closed
// surface, was not read as that edge, since a curve standing still over its seam's span crowded
// the right bracket out of the point's projection.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                1,
                0
            ],
            "radius": 4,
            "height": 4,
            "axis": 0,
            "wedge": 2,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                2,
                4,
                4
            ],
            "radius": 3,
            "height": 5,
            "axis": 0,
            "wedge": 2,
            "jitter": 2
        },
        {
            "op": "loft",
            "size": [
                3,
                5,
                5
            ],
            "top": [
                0,
                1,
                2
            ],
            "turn": 1,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 18,
            "b": 43
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 63,
            "b": 64
        },
        {
            "op": "push",
            "face": 9,
            "steps": 6,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 63,
            "b": 6
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 4,
            "b": 40
        },
        {
            "op": "net",
            "size": [
                3,
                2,
                6
            ],
            "turn": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut along an edge the part already had, on a closed surface)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 400_000);
