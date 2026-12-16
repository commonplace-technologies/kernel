// Guard for fuzz hunt bucket d51db0e2ea (recurrence case, run 57).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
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
                0
            ],
            "radius": 1,
            "height": 4,
            "axis": 1,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "loft",
            "size": [
                4,
                0,
                1
            ],
            "top": [
                0,
                2,
                2
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 1
        }
    ]
};

it("hunt bucket d51db0e2ea-6: combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/frame", "d51db0e2ea", CASE);
}, 120_000);
