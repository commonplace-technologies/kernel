// Guard for fuzz hunt bucket 601336d9b9: the verb soak's pinned sequence (knownVerbBugs.ts, November 2026), which this bucket's fix closed.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 601336d9b9 -->
// It is `it.fails` while the bucket reproduces. The fix's PR flips it to `it`.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                2,
                5
            ],
            "radius": 6,
            "height": 6,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "box",
            "root": true,
            "at": [
                1,
                5,
                0
            ],
            "size": [
                3,
                2,
                5
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "revolve",
            "inner": 3,
            "width": 6,
            "height": 5,
            "degrees": 270,
            "circle": false
        },
        {
            "op": "box",
            "root": true,
            "at": [
                5,
                4,
                3
            ],
            "size": [
                2,
                1,
                2
            ],
            "turn": 2,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 165,
            "steps": -2,
            "reach": 1
        },
        {
            "op": "push",
            "face": 1,
            "steps": 2,
            "reach": 2
        }
    ]
};

it("hunt bucket 601336d9b9 (the verb soak pin of November 2026, fixed with it): push suspect-refusal: push/offset.invalid-result", async () => {
    await expectCleanReplay("verbs/random", "601336d9b9", CASE);
}, 120_000);
