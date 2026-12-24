// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A short cylinder imprinted by a thin one lying across it, whose edge
// passes through a corner of the short one's rim. From that corner the
// curve where the two walls meet climbs within the band of the short
// cylinder's seam for a while (it leaves the seam line quadratically). In
// the moved frame the march read the neighbor wall across that seam as
// meeting the thin wall along a curve out from the corner and back along
// itself, laid it as a closed loop, and the seams then divided no face
// (`classify:seams-do-not-divide`). A curve that retraces itself is a
// tangent contact, which cuts nothing.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                1,
                2
            ],
            "radius": 5,
            "height": 1,
            "axis": 0,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                1,
                1
            ],
            "radius": 5,
            "height": 5,
            "axis": 2,
            "wedge": 1,
            "jitter": 4
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                2,
                2
            ],
            "radius": 2,
            "height": 4,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 26,
            "b": 31
        },
        {
            "op": "push",
            "face": 81,
            "steps": 2,
            "reach": 3
        },
        {
            "op": "move",
            "solid": 8,
            "turn": 3,
            "by": [
                2,
                -3,
                3
            ],
            "scale": false
        },
        {
            "op": "imprint",
            "a": 152,
            "b": 505
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                4,
                1
            ],
            "radius": 5,
            "height": 4,
            "axis": 0,
            "wedge": 3,
            "jitter": 1
        },
        {
            "op": "undo"
        },
        {
            "op": "push",
            "face": 375,
            "steps": 6,
            "reach": 0
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 123,
            "steps": 6,
            "reach": 3
        },
        {
            "op": "push",
            "face": 462,
            "steps": 1,
            "reach": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (curve out and back along a seam)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
