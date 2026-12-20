// Guard for fuzz hunt bucket 6c970ea399 (run 78 case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 6c970ea399 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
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
            "op": "loft",
            "size": [
                1,
                1,
                1
            ],
            "top": [
                1,
                -1,
                2
            ],
            "turn": 0,
            "circle": false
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
            "face": 509,
            "steps": -1,
            "reach": 0
        },
        {
            "op": "push",
            "face": 61,
            "steps": 1,
            "reach": 1
        }
    ]
};

it("hunt bucket 6c970ea399 (run 78): push volume: pull lost volume", async () => {
    await expectCleanReplay("verbs/random", "6c970ea399", CASE);
}, 120_000);
