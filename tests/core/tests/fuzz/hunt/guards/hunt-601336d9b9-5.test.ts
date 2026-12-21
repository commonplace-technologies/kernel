// Guard for fuzz hunt bucket 601336d9b9 (fifth cause, local hunt seed 81): a Skin hung from a box's
// edges, the box face pushed in by 1e-6, a hair over the push's weld. The exact carve joined the Skin's edge onto the
// moved edge within the Boolean's 1e-6 chord, which took the Skin's corners off its surface.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 601336d9b9 -->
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
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "radius": 1,
            "height": 1,
            "axis": 0,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                0,
                2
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
            "op": "skin",
            "a": 825,
            "b": 0
        },
        {
            "op": "push",
            "face": 49,
            "steps": -2,
            "reach": 3
        }
    ]
};

it("hunt bucket 601336d9b9 (5): push suspect-refusal: push/offset.invalid-result", async () => {
    await expectCleanReplay("verbs/random", "601336d9b9", CASE);
}, 120_000);
