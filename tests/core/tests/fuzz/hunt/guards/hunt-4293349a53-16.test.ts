// Guard for fuzz hunt bucket 4293349a53, the case run 92 found after the
// bucket's first fix. It must replay clean in both operand orders.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A quarter cylinder less a box it only touches leaves two quarter
// wedges that touch each other along one line, which is also an edge of
// the box. Intersected with the box, each wedge touches it along a face,
// so neither wedge's edge on the line could be told from the other's,
// and the one left over without the box's partner was refused in one
// order only. Now the one left over is dropped: each wedge's pieces there
// are classified with the rest of it.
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
            "height": 1,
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

it("hunt bucket 4293349a53: combine frame: combine/frame:order (two wedges touching along a box's edge)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE);
}, 240_000);
