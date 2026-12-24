// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A quarter-round bar whose end cap is tangent to a cylinder's wall along
// a line. The curve where the bar's round face meets the wall grazes the
// wall near the bar's corner and ended 4.5e-5 short of it (14 welds). The
// edge from there to the corner lies on the wall, but no bridge was laid
// to a corner of the bar's own face, so the short stretch of the bar's rim
// had no partner (`imprint:point-touch`) and the faceted engine answered,
// differently in each frame. A cut that ends more than a few welds short
// of the corner is now bridged to it.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                1,
                1
            ],
            "radius": 1,
            "height": 2,
            "axis": 1,
            "wedge": 2,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                1,
                1
            ],
            "radius": 4,
            "height": 5,
            "axis": 2,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 16,
            "b": 20
        },
        {
            "op": "undo"
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (grazing cut short of a corner)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
