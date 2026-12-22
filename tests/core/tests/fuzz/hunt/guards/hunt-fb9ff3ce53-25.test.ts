// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 85's seed
// found on main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box, a cylinder, a loft from it and a full revolve, united. The loft's
// wall and the revolve's share a ruling to about 1e-8 of the scale, and two
// curves where the walls meet run along it. Their spans were solved by
// holding one ruling, which is ill-posed along a shared line: the curves'
// points jumped back and forth by 1e-2, the curve crossing solver ran out
// of pairs where they meet the loft face's edge, and in the moved frame the
// imprint refused (runs-beside-edge). Such spans are now read as straight.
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
                3,
                5,
                5
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                2,
                2
            ],
            "radius": 4,
            "height": 6,
            "axis": 1,
            "wedge": 0,
            "jitter": 2
        },
        {
            "op": "loft",
            "size": [
                3,
                3,
                4
            ],
            "top": [
                2,
                1,
                4
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "revolve",
            "inner": 3,
            "width": 3,
            "height": 5,
            "degrees": 360,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 40,
            "b": 20
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (curves along a nearly shared ruling)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
