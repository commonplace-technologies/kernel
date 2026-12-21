// Guard for fuzz hunt bucket 9a248c5f7f (third cause, a local inset sweep): a frame inset of an
// L-shaped face by its arm's half-width. The inner outline pinches to nothing across the arm (an inset side 3e-10
// long) and crossed nowhere, so it passed and the validator undid it (rule 43). Now refused as too far.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9a248c5f7f -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                4,
                1
            ],
            "size": [
                4,
                6,
                3
            ],
            "turn": 1,
            "jitter": 2
        },
        {
            "op": "box",
            "root": true,
            "at": [
                5,
                5,
                1
            ],
            "size": [
                3,
                2,
                2
            ],
            "turn": 2,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 17,
            "steps": -6,
            "reach": 2
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    2,
                    3,
                    -2
                ],
                [
                    3,
                    0,
                    -2
                ]
            ],
            "circle": false
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 26,
            "steps": -4,
            "reach": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 58,
            "b": 1
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 13,
            "steps": 1,
            "reach": 1
        }
    ]
};

it("hunt bucket 9a248c5f7f (3): offset suspect-refusal: offset/offset.invalid-result", async () => {
    await expectCleanReplay("verbs/random", "9a248c5f7f", CASE);
}, 120_000);
