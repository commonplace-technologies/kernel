// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 238449608, case 62).
// It must replay clean.
// Refused in some frames and not others: a section curve that stands still over a third of its
// parameter. The nearest-point search read that span at its far end in one frame and its start in the
// other, so the curve was split with the span on one side of the cut on one operand and on the other
// side on the other, and a seam piece went unpaired (imprint:unpartnered).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                4,
                2,
                0
            ],
            "radius": 3,
            "height": 4,
            "axis": 2,
            "wedge": 0,
            "jitter": 4
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                4,
                2,
                1
            ],
            "radius": 3,
            "height": 5,
            "axis": 1,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 127,
            "steps": 1,
            "reach": 0
        },
        {
            "op": "push",
            "face": 243,
            "steps": -2,
            "reach": 2
        },
        {
            "op": "imprint",
            "a": 506,
            "b": 12
        },
        {
            "op": "imprint",
            "a": 5,
            "b": 470
        },
        {
            "op": "skin",
            "a": 290,
            "b": 6
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 1,
            "b": 59
        },
        {
            "op": "box",
            "root": true,
            "at": [
                5,
                6,
                4
            ],
            "size": [
                6,
                6,
                1
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 2,
            "b": 36
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                4,
                5
            ],
            "radius": 4,
            "height": 2,
            "axis": 0,
            "wedge": 3,
            "jitter": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a curve standing still over a long span, read at its start)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
