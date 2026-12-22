// Guard for fuzz hunt bucket 4293349a53, the shrunk case run 85 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box turned 1e-7 intersected with a cylinder its side is tangent to.
// The side cuts the wall in an ellipse whose major radius is 1e7: one
// order keeps a sliver of the box's side, the other a sliver of the wall
// 1e-7 from it. The wall's sliver was measured as no area (its ellipse
// chorded once at the major radius's sag) and no flux (no fill to orient
// it by), so the two orders' volumes differed by 1e-4. An ellipse is now
// sized by the piece it sweeps, and a face with no fill is oriented by its
// loops' vector area.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                3,
                0
            ],
            "size": [
                2,
                3,
                2
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                5,
                1
            ],
            "radius": 4,
            "height": 3,
            "axis": 1,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket 4293349a53: combine frame: combine/frame:order", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE);
}, 120_000);
