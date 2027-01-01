// Guard for fuzz hunt bucket 9469d959f3 (the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9469d959f3 -->).
// A lone wall between two cut edges, raised: its base is ruled as it is, not flat.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "revolve",
            "inner": 2,
            "width": 4,
            "height": 5,
            "degrees": 90,
            "circle": true,
            "root": true,
            "at": [
                0,
                3
            ]
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 5,
            "height": 3,
            "degrees": 180,
            "circle": false,
            "root": true,
            "at": [
                0,
                0
            ]
        },
        {
            "op": "push",
            "face": 168,
            "steps": 4,
            "reach": 0,
            "near": true
        },
        {
            "op": "push",
            "face": 243,
            "steps": -2,
            "reach": 3,
            "near": true
        },
        {
            "op": "push",
            "face": 137,
            "steps": 1,
            "reach": 1
        },
        {
            "op": "push",
            "face": 446,
            "steps": 5,
            "reach": 0,
            "near": true
        }
    ]
};

it('hunt bucket 9469d959f3: push suspect-refusal: push/cannot-build', async () => {
    await expectCleanReplay('verbs/revolve-push', '9469d959f3', CASE);
}, 120_000);
