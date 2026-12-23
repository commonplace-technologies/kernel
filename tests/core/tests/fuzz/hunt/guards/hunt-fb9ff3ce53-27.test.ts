// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A round loft and a square one, subtracted. Where the round loft's wall
// cuts a flat side of the square one, the cut curve grazes an edge of that
// side: the two stay within the tolerance over about 1e-4 and cross once
// there. The curve crossing solver read the stretch as 3 to 9 roots, a
// different count at each resolution, so it never settled, and in the
// moved frame the imprint refused (`runs-beside-edge`). The run was read as
// one contact only when every root in it was flagged tangent, and the
// roots near the crossing were not. A run with a tangent root that the
// curves part from on both sides is now one contact.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                0,
                0,
                0
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "loft",
            "size": [
                5,
                0,
                5
            ],
            "top": [
                1,
                -2,
                1
            ],
            "turn": 1,
            "circle": true
        },
        {
            "op": "loft",
            "size": [
                6,
                6,
                6
            ],
            "top": [
                -1,
                2,
                4
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 37,
            "b": 61
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (curve grazing a face edge)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
