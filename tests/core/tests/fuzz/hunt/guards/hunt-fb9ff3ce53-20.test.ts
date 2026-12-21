// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 78 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Cylinder wedges, a revolve of a circle (270°) and a pushed box. In one
// frame the unite meets one of the revolve's patches in a closed curve that
// crosses the patch's edge; the imprint starts such a loop again at a
// crossing, and a closed `patch-intersection` had no way to (only a
// `surface-intersection`, an arc or an ellipse did), so the exact Boolean
// refused it (`curve-unsplittable`) in that frame only. Its chart is now
// started again at the crossing, as a `surface-intersection`'s is.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                1,
                1,
                1
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                1,
                1,
                2
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "loft",
            "size": [
                5,
                1,
                3
            ],
            "top": [
                1,
                -1,
                2
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 3,
            "height": 3,
            "degrees": 270,
            "circle": true
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                0,
                4
            ],
            "radius": 1,
            "height": 3,
            "axis": 1,
            "wedge": 0,
            "jitter": 3
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                2,
                2,
                3
            ],
            "radius": 1,
            "height": 6,
            "axis": 0,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 8,
            "b": 24
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-20): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
