// Guard for fuzz hunt bucket 472692e461, sixth cause (hunt run 81, verbs/random).
// A unite moved a half-cylinder's corner 1e-6 onto a touching box's; its flat end face, still
// `planar`, was pushed in 1.5e-6 by a carve whose prism cap (the new floor) read as a twisted
// `ruled` quad.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 472692e461 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                5,
                0,
                6
            ],
            "radius": 1,
            "height": 1,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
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
            "op": "fold",
            "size": [
                2,
                1,
                0
            ],
            "crease": 0,
            "degrees": 0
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
            "root": false,
            "at": [
                5,
                1,
                0
            ],
            "size": [
                1,
                1,
                6
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "fold",
            "size": [
                2,
                1,
                0
            ],
            "crease": 0,
            "degrees": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 20,
            "b": 62
        },
        {
            "op": "push",
            "face": 463,
            "steps": -3,
            "reach": 3
        }
    ]
};

it("hunt bucket 472692e461: push paper: a new face is not paper: ruled none (run 81 case)", async () => {
    await expectCleanReplay("verbs/random", "472692e461", CASE);
}, 120_000);
