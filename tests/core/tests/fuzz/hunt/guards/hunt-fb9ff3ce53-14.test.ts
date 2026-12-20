// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 78 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// An oblique cylinder (a loft of two circles) less a flat four-sided loft
// whose plane is tangent to the cylinder: the cut, an ellipse, touches one
// of the flat face's edges at a point. Unmoved, the touch is exact; the
// curve solver found a root at every seed along the few microns where the
// curves stay within the tolerance, kept a different number of them at
// each resolution, never settled, and the imprint refused the cut as
// running beside the edge. A moved copy rounded the touch apart and
// answered. Roots joined by such a stretch are now one tangent contact.
const CASE: unknown = {
    "steps": [
        {
            "op": "loft",
            "size": [
                1,
                0,
                2
            ],
            "top": [
                -1,
                -2,
                0
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "loft",
            "size": [
                3,
                -1,
                2
            ],
            "top": [
                -1,
                -2,
                1
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 58,
            "b": 64
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-14): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
