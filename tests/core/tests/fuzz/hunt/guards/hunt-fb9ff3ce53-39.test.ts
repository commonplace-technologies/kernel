// Guard for fuzz hunt bucket fb9ff3ce53, case 13 of the run-88 replay.
// It must replay clean.
// A cylinder whose wall touches a wedge's flat side along the ruling the
// wall's seam lies on, and crosses the wedge's curved wall. The seam,
// laid on the flat side along the touch, stayed there as a line with a
// loose end once the cuts had opened the wall and taken the seam out: a
// seam on one operand, with no partner. It is now read as a line contact
// (the solids touch there and stay apart), and the line taken out.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                6,
                3
            ],
            "radius": 6,
            "height": 3,
            "axis": 1,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                4,
                5
            ],
            "radius": 2,
            "height": 5,
            "axis": 0,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 20,
            "b": 21
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 6,
            "height": 5,
            "degrees": 270,
            "circle": false
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a wall touching a flat side along its seam's ruling)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
