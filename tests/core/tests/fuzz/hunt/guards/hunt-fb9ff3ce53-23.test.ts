// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 85 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder wedge minus a box turned 1e-7 about its corner, whose edge
// lies along the wall. The wall's end circle, imprinted on the box, was
// clipped a band past the box's bottom edge; the box's lines on the end
// cap end at the box corner, 1e-7 inside the circle. The two ends were a
// band apart give or take rounding: one frame moved the lines onto the
// circle's end, the moved frame did not, and its seams could not be
// paired (`imprint:point-touch`). The circle's piece is now cut back to
// the lines' end on it, so both frames meet at the corner.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                -1,
                4,
                3
            ],
            "radius": 6,
            "height": 3,
            "axis": 1,
            "wedge": 3,
            "jitter": 1
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                1,
                3
            ],
            "size": [
                3,
                1,
                1
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
