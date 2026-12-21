// Guard for fuzz hunt bucket fb9ff3ce53, a shrunk case run 81 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder and a 1° revolve of a circle about its axis, the circle
// tangent to the wall, then an intersect: the solids touch only along the
// revolve's inner rim. The rim arcs were seams with no partner on the
// cylinder, read as a touch at a point in one order (a pinched result,
// refused), as unpartnered in the other (the faceted fallback), and as no
// touch in a third frame (empty). An edge of one solid the other only
// touches along is now a line contact, and every frame reads empty.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "radius": -1,
            "height": 2,
            "axis": 0,
            "wedge": 0,
            "jitter": 2
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 4,
            "height": 3,
            "degrees": 1,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-21): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
