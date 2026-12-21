// Guard for fuzz hunt bucket 2f572970a6, third case (hunt run 81, verbs/frame).
// A skin through a box drew a slit into the box's wall from its corner. A push that fused a
// grown face carried the slit with the sheets, its end a copy of the corner, and the commit's
// imprint drew the slit again: a stray line the next push left the complex invalid over (b1 < 0).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f572970a6 -->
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
                1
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
                1,
                2,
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
            "op": "skin",
            "a": 1000,
            "b": 1016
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
            "op": "push",
            "face": 5,
            "steps": 1,
            "reach": 0
        },
        {
            "op": "push",
            "face": 0,
            "steps": 1,
            "reach": 0
        }
    ]
};

it("hunt bucket 2f572970a6: push postcondition-refused: push/postcondition-refused (run 81 case)", async () => {
    await expectCleanReplay("verbs/frame", "2f572970a6", CASE);
}, 120_000);
