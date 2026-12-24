// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A swept box and a revolve made of rational Bézier patches, combined. A
// corner of the box lands on one of the revolve's patches; where the two
// seams join, neither side's point for that corner lay on the patch to its
// band (3.1e-9 off, the band 1.65e-9), and in the identity frame the
// result failed validation. A seam vertex off a patch past its band at
// every point offered now keeps the gap as its own tolerance (ADR-126 D8).
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                2,
                0,
                4
            ],
            "radius": 6,
            "height": 6,
            "axis": 0,
            "wedge": 2,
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
                2,
                1,
                3
            ],
            "turn": 0,
            "jitter": 3
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 21,
            "b": 14
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    1,
                    -2,
                    -2
                ],
                [
                    1,
                    -2,
                    -2
                ],
                [
                    2,
                    0,
                    0
                ]
            ],
            "circle": true
        },
        {
            "op": "imprint",
            "a": 9,
            "b": 8
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 3,
            "height": 4,
            "degrees": 180,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 58,
            "b": 22
        },
        {
            "op": "move",
            "solid": 46,
            "turn": 2,
            "by": [
                -4,
                2,
                -4
            ],
            "scale": false
        },
        {
            "op": "undo"
        },
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                4,
                5
            ],
            "size": [
                2,
                5,
                1
            ],
            "turn": 2,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                5,
                0
            ],
            "radius": 1,
            "height": 4,
            "axis": 0,
            "wedge": 2,
            "jitter": 1
        },
        {
            "op": "net",
            "size": [
                6,
                5,
                3
            ],
            "turn": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (box corner on a revolve's patch)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
