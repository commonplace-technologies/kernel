// Guard for fuzz hunt bucket fb9ff3ce53, case 18 of the run-88 replay.
// It must replay clean.
// A cylinder lying on the flat side of a half cylinder standing up, its end
// cap in the plane the half cylinder's curved wall is tangent to along
// their shared edge. The wall and the lying cylinder's side cross along a
// curve that hugs the cap's rim within the tolerance for 0.02 near the
// point where the lying cylinder touches the flat side; the curve stopped
// short on both sides there. The rim's two pieces between were not carried
// onto the curved wall, as one end of each was the loose end of the
// stopped curve, not a corner, and the imprint refused (unpartnered). A
// seam may now end on a wire's loose end.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                4,
                2
            ],
            "radius": 4,
            "height": 4,
            "axis": 0,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                6,
                3
            ],
            "radius": 4,
            "height": 1,
            "axis": 1,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 40,
            "b": 63
        },
        {
            "op": "push",
            "face": 150,
            "steps": 4,
            "reach": 3
        },
        {
            "op": "undo"
        },
        {
            "op": "loft",
            "size": [
                1,
                4,
                3
            ],
            "top": [
                -2,
                -2,
                3
            ],
            "turn": 1,
            "circle": false
        },
        {
            "op": "skin",
            "a": 755,
            "b": 375
        },
        {
            "op": "imprint",
            "a": 71,
            "b": 88
        },
        {
            "op": "skin",
            "a": 909,
            "b": 469
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a section curve hugging a rim where the other wall is tangent to the cap)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
