// Guard for fuzz hunt bucket fb9ff3ce53, case 23 of the run-88 replay.
// It must replay clean.
// A circle loft's wall cut by a square loft's flat side in an ellipse that
// touches the side's edges. Against one edge the curve solver found 3 to
// 15 roots along the touch, 22 tolerances long, that never settled; two
// of them 5e-7 apart read as the curve standing still, so the run was not
// joined into one touch, and the imprint refused (runs-beside-edge) in
// one frame. A root within the tolerance of the one before is now that
// root read again.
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
                3
            ],
            "radius": 3,
            "height": 1,
            "axis": 1,
            "wedge": 2,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                6,
                4
            ],
            "size": [
                2,
                2,
                1
            ],
            "turn": 0,
            "jitter": 4
        },
        {
            "op": "loft",
            "size": [
                6,
                3,
                5
            ],
            "top": [
                1,
                -2,
                1
            ],
            "turn": 1,
            "circle": true
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                6,
                1
            ],
            "radius": 3,
            "height": 3,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 459,
            "steps": -2,
            "reach": 1
        },
        {
            "op": "loft",
            "size": [
                6,
                6,
                6
            ],
            "top": [
                -1,
                2,
                4
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "push",
            "face": 159,
            "steps": -5,
            "reach": 3
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 37,
            "b": 61
        },
        {
            "op": "box",
            "root": true,
            "at": [
                6,
                1,
                4
            ],
            "size": [
                2,
                1,
                5
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "fold",
            "size": [
                6,
                6,
                0
            ],
            "crease": 1,
            "degrees": -120
        },
        {
            "op": "skin",
            "a": 855,
            "b": 962
        },
        {
            "op": "imprint",
            "a": 318,
            "b": 73
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (an ellipse touching a flat side's edge)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
