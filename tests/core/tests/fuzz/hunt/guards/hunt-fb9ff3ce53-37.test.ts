// Guard for fuzz hunt bucket fb9ff3ce53, the smallest case of the seed-92
// rerun on the branch of the 12-24 fixes. It must replay clean.
// A box united with a circle loft whose wall crosses the box's top edge
// twice 8e-4 apart, dipping 9e-8 past it between: the edge's stretch there
// lies on the loft within tolerance, a seam on the box no loft edge
// partnered. Where the loft's seam ruling cut that stretch (the moved
// frame), the end bridges joined the two cut ends across it; without an
// outline point between them (the identity frame), nothing did, and the
// imprint refused. The later cut's end bridge now joins the two ends.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                1,
                0
            ],
            "size": [
                3,
                5,
                1
            ],
            "turn": 3,
            "jitter": 2
        },
        {
            "op": "loft",
            "size": [
                5,
                5,
                5
            ],
            "top": [
                -2,
                2,
                2
            ],
            "turn": 1,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 57,
            "b": 29
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (two cut ends either side of a grazed edge)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
