// Guard for fuzz hunt bucket 9469d959f3 (the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9469d959f3 -->).
// An arc a Boolean left a millionth short of its corner: the copy of the corner keeps its tolerance.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                5,
                5
            ],
            "radius": 4,
            "height": 1,
            "axis": 1,
            "wedge": 0,
            "jitter": 3
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                4,
                3
            ],
            "radius": 1,
            "height": 1,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 0,
            "b": 0
        },
        {
            "op": "push",
            "face": 510,
            "steps": 1,
            "reach": 0
        }
    ]
};

it('hunt bucket 9469d959f3: push suspect-refusal: push/cannot-build', async () => {
    await expectCleanReplay('verbs/random', '9469d959f3', CASE);
}, 120_000);
