// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 587542204, case 87).
// It must replay clean.
// Refused in some frames and not others: a quarter wedge of a cylinder whose round wall touches the
// flat bottom of another along a line ending at that bottom's rim. The cut leaving the corner there
// along the rim was sorted into the flat face's sector, and the other solid was left a face round a
// handle (imprint:invalid) in one frame. Past that, the intersection of two solids that touch at a
// point threw in one operand order: a straight piece of no length where two cuts meet was laid as a
// link of the cut, an edge between two vertices at one point.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                2,
                4
            ],
            "radius": 6,
            "height": 3,
            "axis": 1,
            "wedge": 1,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                4,
                6
            ],
            "radius": 4,
            "height": 6,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 58,
            "b": 5
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 46,
            "b": 62
        },
        {
            "op": "imprint",
            "a": 153,
            "b": 509
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                4,
                0
            ],
            "size": [
                1,
                2,
                6
            ],
            "turn": 3,
            "jitter": 4
        },
        {
            "op": "sweep",
            "size": 1,
            "path": [
                [
                    0,
                    0,
                    1
                ],
                [
                    0,
                    0,
                    2
                ]
            ],
            "circle": true
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a wedge's wall along a flat bottom to its rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
