// Guard for fuzz hunt bucket 6c970ea399, second cause (hunt run 33, verbs/random).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 6c970ea399 -->
// Two boxes touching along an edge, united into one mesh, then a face of the
// small one that holds the shared edge pulled out: the in-place move slid
// the shared corners and leaned the other box's side in.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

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
                1,
                1,
                1
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                0,
                0
            ],
            "size": [
                1,
                1,
                3
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "net",
            "size": [
                1,
                1,
                1
            ],
            "turn": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                -1,
                1,
                0
            ],
            "size": [
                3,
                2,
                3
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
            "height": 1,
            "axis": 0,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 2,
            "b": 2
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
            "op": "push",
            "face": 432,
            "steps": 1,
            "reach": 0
        }
    ]
};

it("hunt bucket 6c970ea399: push volume: pull lost volume", async () => {
    await expectCleanReplay("verbs/random", "6c970ea399", CASE);
}, 120_000);
