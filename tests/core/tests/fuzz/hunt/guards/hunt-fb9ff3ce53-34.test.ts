// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A loft tangent to a quarter cylinder's wall at a corner point. The cut
// along the loft starts at that point, where the two surfaces of its chart
// touch, and its points within a few microns of the start fell back on a
// chord. The crossing solver counted every such read as a miss, refused
// the pair as unresolved once it had read hundreds near that one end, and
// the imprint refused the face as runs-beside-edge in the identity frame.
// A chord read within the tolerance of a curve's end is no longer counted.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                0,
                0
            ],
            "radius": 6,
            "height": 6,
            "axis": 1,
            "wedge": 1,
            "jitter": 1
        },
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                4,
                5
            ],
            "size": [
                4,
                1,
                3
            ],
            "turn": 2,
            "jitter": 1
        },
        {
            "op": "imprint",
            "a": 450,
            "b": 196
        },
        {
            "op": "loft",
            "size": [
                3,
                1,
                6
            ],
            "top": [
                -1,
                2,
                1
            ],
            "turn": 3,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 29,
            "b": 4
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 9,
            "b": 54
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                2
            ],
            "size": [
                2,
                1,
                4
            ],
            "turn": 0,
            "jitter": 4
        },
        {
            "op": "imprint",
            "a": 208,
            "b": 148
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 5,
            "height": 1,
            "degrees": 360,
            "circle": false
        },
        {
            "op": "push",
            "face": 276,
            "steps": 5,
            "reach": 2
        },
        {
            "op": "undo"
        },
        {
            "op": "net",
            "size": [
                2,
                2,
                4
            ],
            "turn": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (cut from a tangent point)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
