// Guard for fuzz hunt bucket 9469d959f3 (the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 9469d959f3 -->).
// As guard 13, beside a patch's edge.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "revolve",
            "inner": 1,
            "width": 5,
            "height": 4,
            "degrees": 360,
            "circle": true,
            "root": true,
            "at": [
                0,
                4
            ]
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                5,
                1
            ],
            "size": [
                6,
                1,
                1
            ],
            "turn": 2,
            "jitter": 3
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
            "height": 4,
            "axis": 0,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "undo"
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 21,
            "steps": 2,
            "reach": 2,
            "near": true
        },
        {
            "op": "push",
            "face": 55,
            "steps": 5,
            "reach": 2,
            "near": true
        },
        {
            "op": "push",
            "face": 395,
            "steps": 5,
            "reach": 0,
            "near": true
        },
        {
            "op": "push",
            "face": 54,
            "steps": 5,
            "reach": 0
        }
    ]
};

it('hunt bucket 9469d959f3: push suspect-refusal: push/cannot-build', async () => {
    await expectCleanReplay('verbs/revolve-push', '9469d959f3', CASE);
}, 120_000);
