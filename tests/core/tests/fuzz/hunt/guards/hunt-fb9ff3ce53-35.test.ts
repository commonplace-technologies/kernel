// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A quarter torus and a slanted cone frustum. The frustum's wall crosses
// the torus's flat end within 2e-4 of its rim, over 0.015: a thin lens on
// the end and on the torus patch beside it. The end's section sampled its
// distance to the rim at 16 and 32 points, stepped over the dip and kept
// no lens; the torus patch's march started a walk on the rim and took the
// rim point it stood on as the walk's far end. Each frame found the lens on
// one face or neither, and the imprint refused seams-do-not-divide in the
// identity frame. The section now searches a sampled dip that may pass
// zero, and the walk steps nearer when its end is its own start.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                5,
                1,
                1
            ],
            "size": [
                2,
                2,
                6
            ],
            "turn": 3,
            "jitter": 1
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                4,
                3
            ],
            "size": [
                1,
                6,
                4
            ],
            "turn": 2,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 461,
            "steps": -3,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 45,
            "b": 13
        },
        {
            "op": "loft",
            "size": [
                1,
                6,
                3
            ],
            "top": [
                2,
                -1,
                3
            ],
            "turn": 2,
            "circle": true
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 4,
            "height": 2,
            "degrees": 90,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 35,
            "b": 22
        },
        {
            "op": "push",
            "face": 105,
            "steps": -5,
            "reach": 1
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                5,
                3,
                5
            ],
            "radius": 4,
            "height": 6,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 51,
            "b": 24
        },
        {
            "op": "push",
            "face": 59,
            "steps": -4,
            "reach": 2
        },
        {
            "op": "net",
            "size": [
                3,
                4,
                1
            ],
            "turn": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a lens grazing a rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
