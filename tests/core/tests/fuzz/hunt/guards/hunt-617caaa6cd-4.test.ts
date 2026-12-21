// Guard for fuzz hunt bucket 617caaa6cd (fifth cause), from the seed-39 verbs/random case.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                3,
                2
            ],
            "radius": 1,
            "height": 1,
            "axis": 2,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                1,
                1
            ],
            "size": [
                2,
                3,
                1
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 1,
            "b": 0
        },
        {
            "op": "push",
            "face": 432,
            "steps": 1,
            "reach": 2
        }
    ]
};

it("hunt bucket 617caaa6cd (4): push paper: a new face is not paper", async () => {
    await expectCleanReplay("verbs/random", "617caaa6cd", CASE);
}, 120_000);
