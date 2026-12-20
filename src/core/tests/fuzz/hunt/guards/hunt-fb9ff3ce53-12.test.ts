// Guard for fuzz hunt bucket fb9ff3ce53, a case rebuilt from run 78's seeds on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A jittered quarter cylinder and a box, united with a half cylinder on
// the same axis. The box's flat faces and the cylinder caps fall in one
// ADR-310 alias class; the snap moved a corner of a straight-edged face
// that is also the end of a curved neighbor's arc, 1.3e-6, so the arc no
// longer ended at its vertex and the exact Boolean refused the operand
// (`input:not-closed`) in place while the moved copy answered. The snap
// now leaves every vertex where a curved edge ends (ADR-310 D3).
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
                1,
                1
            ],
            "turn": 0,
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
            "height": -1,
            "axis": 0,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-12): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
