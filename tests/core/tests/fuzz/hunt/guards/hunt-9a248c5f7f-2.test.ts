// Guard for fuzz hunt bucket 9a248c5f7f (second cause, a local inset sweep): a frame inset by half
// the face's width. The inner outline goes to a point (or a hair of a segment), and the validity check measured its
// area against its own extent, which is rounding: it passed, and the validator undid the inset (rule 40). The inset is
// now refused as too far, with the safe distance.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9a248c5f7f -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                4,
                6
            ],
            "size": [
                1,
                2,
                3
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                4,
                2
            ],
            "size": [
                6,
                2,
                2
            ],
            "turn": 1,
            "jitter": 1
        },
        {
            "op": "loft",
            "size": [
                1,
                2,
                1
            ],
            "top": [
                0,
                1,
                3
            ],
            "turn": 2,
            "circle": false
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 6,
            "steps": 1,
            "reach": 0
        }
    ]
};

it("hunt bucket 9a248c5f7f (2): offset suspect-refusal: offset/offset.invalid-result", async () => {
    await expectCleanReplay("verbs/random", "9a248c5f7f", CASE);
}, 120_000);
