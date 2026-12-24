// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder cut against a turned box whose top edge passes over the
// cylinder's end circle, the cylinder 3e-7 proud of the top. The cut where
// the wall meets the top ends on the box's edge a little short of the
// cylinder's cap, and the box's edge is laid on the wall from there to the
// cap (`ImprintEndBridge`). That stretch was clipped loosely, so it ended a
// band past the cap; whether that end read as on the cap's circle depended
// on rounding, and in the identity frame it split the circle a band from
// the cut's own end, a stub no seam partnered (`imprint:point-touch`). The
// stretch is now clipped where the edge crosses the cap.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                3,
                5,
                2
            ],
            "size": [
                5,
                2,
                3
            ],
            "turn": 2,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                3,
                4,
                2
            ],
            "radius": 3,
            "height": 6,
            "axis": 1,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "move",
            "solid": 19,
            "turn": 2,
            "by": [
                4,
                -4,
                2
            ],
            "scale": false
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                6,
                4
            ],
            "radius": 2,
            "height": 1,
            "axis": 1,
            "wedge": 0,
            "jitter": 3
        },
        {
            "op": "push",
            "face": 141,
            "steps": -3,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 38,
            "b": 63
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 48,
            "b": 28
        },
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                2,
                3
            ],
            "size": [
                5,
                4,
                6
            ],
            "turn": 3,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 39,
            "b": 51
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 5,
            "b": 64
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (edge laid past a cap)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
