// Guard for fuzz hunt bucket 2f572970a6, second case: hunt run 39, verbs/random.
// A push joined the pushed box to a box 7e-7 beside it; a skin sheet attached to both
// had a corner moved onto the union's corner for a join that was then refused, and the
// corner stayed moved, 1e-6 off the sheet's trimmed-rail surface (rule 21).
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
                1,
                4
            ],
            "size": [
                2,
                1,
                1
            ],
            "turn": 3,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                0,
                2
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
            "op": "skin",
            "a": 444,
            "b": 34
        },
        {
            "op": "push",
            "face": 196,
            "steps": 1,
            "reach": 0
        }
    ]
};

it("hunt bucket 2f572970a6 (run 39): push postcondition-refused: push/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "2f572970a6", CASE);
}, 120_000);
