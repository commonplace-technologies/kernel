// Guard for fuzz hunt bucket 4293349a53, the smallest case of the seed-92
// rerun on the branch of the 12-24 fixes. It must replay clean.
// A 270-degree cylinder with a box cut from beside its axis is one solid
// pinched along the axis: two edges there, one between the wedge's flat
// sides and one between the notch's. Intersected with the box, the box's
// edge on that line partnered one of them and left the other; the pairing
// that drops the edge whose faces do not lie on the other operand read
// only two solids touching, not one pinched, and the imprint refused in
// one operand order. A pinched solid's two edges are read the same way.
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
            "radius": 1,
            "height": 2,
            "axis": 1,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                1,
                2
            ],
            "size": [
                1,
                3,
                1
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 0,
            "b": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (a solid pinched along a line)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE);
}, 240_000);
