// Guard for fuzz hunt bucket 9469d959f3 (the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9469d959f3 -->).
// A face of a sheet joined to a solid by an edge: the sheet stays open when it is pushed.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "revolve",
            "inner": 0,
            "width": 3,
            "height": 3,
            "degrees": 180,
            "circle": false,
            "root": true,
            "at": [
                4,
                5
            ]
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 6,
            "height": 4,
            "degrees": 360,
            "circle": false,
            "root": true,
            "at": [
                2,
                5
            ]
        },
        {
            "op": "push",
            "face": 382,
            "steps": -4,
            "reach": 0
        },
        {
            "op": "push",
            "face": 310,
            "steps": -2,
            "reach": 1
        }
    ]
};

it('hunt bucket 9469d959f3: push suspect-refusal: push/cannot-build', async () => {
    await expectCleanReplay('verbs/revolve-push', '9469d959f3', CASE);
}, 120_000);
