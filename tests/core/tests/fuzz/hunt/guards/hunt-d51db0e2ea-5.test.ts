// Guard for fuzz hunt bucket d51db0e2ea (recurrence case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                6,
                1
            ],
            "size": [
                5,
                1,
                5
            ],
            "turn": 3,
            "jitter": 4
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                6,
                4,
                3
            ],
            "radius": 6,
            "height": 5,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 1,
            "b": 0
        }
    ]
};

it("hunt bucket d51db0e2ea-5: combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d51db0e2ea", CASE);
}, 120_000);
