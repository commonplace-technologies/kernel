// Guard for fuzz hunt bucket 617caaa6cd (fourth cause), from the seed-39 verbs/random case.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                0,
                0
            ],
            "size": [
                1,
                1,
                1
            ],
            "turn": 1,
            "jitter": 4
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                0,
                0
            ],
            "radius": 1,
            "height": 5,
            "axis": 1,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 0
        },
        {
            "op": "push",
            "face": 0,
            "steps": -2,
            "reach": 3
        }
    ]
};

it("hunt bucket 617caaa6cd (3): push paper: a new face is not paper", async () => {
    await expectCleanReplay("verbs/random", "617caaa6cd", CASE);
}, 120_000);
