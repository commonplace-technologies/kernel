// Guard for fuzz hunt bucket fb9ff3ce53, case 23 of the seed-92 rerun.
// It must replay clean.
// Refused at the imprint (no exact form for a curve) in one frame; it
// replays clean since the march no longer steps onto a curve beside the
// one it traces.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                1,
                1
            ],
            "size": [
                3,
                1,
                2
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                2,
                0,
                1
            ],
            "radius": 1,
            "height": 3,
            "axis": 0,
            "wedge": 2,
            "jitter": 1
        },
        {
            "op": "push",
            "face": 229,
            "steps": 1,
            "reach": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 51,
            "b": 2
        },
        {
            "op": "loft",
            "size": [
                4,
                5,
                6
            ],
            "top": [
                2,
                0,
                1
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "net",
            "size": [
                6,
                2,
                4
            ],
            "turn": 0
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 4,
            "height": 2,
            "degrees": 180,
            "circle": true
        },
        {
            "op": "skin",
            "a": 7,
            "b": 318
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                3,
                6,
                5
            ],
            "radius": 3,
            "height": 2,
            "axis": 2,
            "wedge": 2,
            "jitter": 3
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 167,
            "steps": -6,
            "reach": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 44,
            "b": 52
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a march stepping onto a curve beside it, second case)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
