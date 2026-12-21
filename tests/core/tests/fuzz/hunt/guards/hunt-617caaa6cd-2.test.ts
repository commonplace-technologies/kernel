// Guard for fuzz hunt bucket 617caaa6cd (third cause), from the seed-33 verbs/frame case.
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
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                1,
                5
            ],
            "radius": 3,
            "height": 4,
            "axis": 1,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                0,
                -1
            ],
            "size": [
                2,
                4,
                6
            ],
            "turn": 3,
            "jitter": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                3,
                3
            ],
            "size": [
                2,
                1,
                6
            ],
            "turn": 3,
            "jitter": 3
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 21,
            "b": 25
        },
        {
            "op": "revolve",
            "inner": 2,
            "width": 4,
            "height": 5,
            "degrees": 90,
            "circle": true
        },
        {
            "op": "undo"
        },
        {
            "op": "push",
            "face": 272,
            "steps": -4,
            "reach": 1
        }
    ]
};

it("hunt bucket 617caaa6cd (2): push paper: a new face is not paper", async () => {
    await expectCleanReplay("verbs/frame", "617caaa6cd", CASE);
}, 120_000);
