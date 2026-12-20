// Guard for fuzz hunt bucket fb9ff3ce53, a case rebuilt from run 78's seeds on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two cylinders on crossing axes (one a jittered half) and a box,
// intersected: the same cause as -12, an alias-class snap moving a corner
// that a curved neighbor's arc ends at, so the exact Boolean refused in
// place and answered when moved.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                0,
                0
            ],
            "radius": 1,
            "height": 1,
            "axis": 0,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                0,
                0
            ],
            "radius": 1,
            "height": 1,
            "axis": 1,
            "wedge": 1,
            "jitter": 3
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                1,
                2,
                1
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-13): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
