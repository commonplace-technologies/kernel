// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two crossing cylinders whose walls touch at one point: the curve where
// they meet passes through that point twice. Where two surfaces touch, the
// solve's point is off both by about the square root of its error; in the
// moved frame the vertex there was 5e-9 off the end of each side's charted
// seam, past the validator's band (`imprint:invalid`). A charted seam's
// end is now read like a conic's: a vertex on a curved face keeps the gap
// as its own tolerance (ADR-126 D8).
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                2,
                4
            ],
            "radius": 1,
            "height": 3,
            "axis": 1,
            "wedge": 0,
            "jitter": 4
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                3,
                0
            ],
            "radius": 3,
            "height": 6,
            "axis": 0,
            "wedge": 0,
            "jitter": 4
        },
        {
            "op": "push",
            "face": 286,
            "steps": 2,
            "reach": 2
        },
        {
            "op": "imprint",
            "a": 279,
            "b": 350
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 7,
            "b": 28
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                4,
                4
            ],
            "radius": 4,
            "height": 6,
            "axis": 0,
            "wedge": 3,
            "jitter": 3
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 23,
            "steps": 6,
            "reach": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                6,
                5
            ],
            "size": [
                4,
                4,
                5
            ],
            "turn": 1,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 52,
            "b": 62
        },
        {
            "op": "skin",
            "a": 660,
            "b": 279
        },
        {
            "op": "revolve",
            "inner": 2,
            "width": 1,
            "height": 2,
            "degrees": 360,
            "circle": true
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 2,
            "height": 1,
            "degrees": 90,
            "circle": true
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (charted seam ending at a touch point)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
