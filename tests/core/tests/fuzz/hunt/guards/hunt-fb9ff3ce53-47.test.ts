// Guard for fuzz hunt bucket fb9ff3ce53, case 5 of the seed-92 rerun.
// It must replay clean.
// A box inside a cylinder, one side tangent to the wall along a line. The
// wall piece inside the box was sampled on that line, read as lying on the
// box's side and dropped with it (unbalanced-seam). It is read beside the
// side now.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                6,
                1,
                2
            ],
            "radius": 6,
            "height": 5,
            "axis": 0,
            "wedge": 0,
            "jitter": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                0,
                2
            ],
            "size": [
                2,
                4,
                2
            ],
            "turn": 3,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 28,
            "b": 26
        },
        {
            "op": "push",
            "face": 3,
            "steps": 3,
            "reach": 3
        },
        {
            "op": "move",
            "solid": 63,
            "turn": 1,
            "by": [
                -3,
                1,
                4
            ],
            "scale": true
        },
        {
            "op": "net",
            "size": [
                4,
                6,
                4
            ],
            "turn": 3
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 1,
            "b": 22
        },
        {
            "op": "net",
            "size": [
                3,
                4,
                6
            ],
            "turn": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                3,
                6,
                0
            ],
            "size": [
                2,
                4,
                2
            ],
            "turn": 1,
            "jitter": 2
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cylinder wall tangent to a box side inside it)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
