// Guard for fuzz hunt bucket 0d844d5f65.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "arc",
            "start": [
                4,
                3,
                2
            ],
            "through": [
                0,
                0,
                3
            ],
            "end": [
                0,
                6,
                2
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    4,
                    3,
                    2
                ],
                [
                    7,
                    0,
                    2
                ],
                [
                    8,
                    6,
                    2
                ],
                [
                    0,
                    6,
                    2
                ],
                [
                    0,
                    0,
                    0
                ]
            ]
        },
        {
            "op": "arc",
            "start": [
                4,
                3,
                2
            ],
            "through": [
                0,
                0,
                2
            ],
            "end": [
                7.510400000000001,
                3,
                2
            ]
        },
        {
            "op": "arc",
            "start": [
                7.510400000000001,
                3,
                2
            ],
            "through": [
                5,
                2,
                2
            ],
            "end": [
                0,
                0,
                0
            ]
        }
    ]
};

it("hunt bucket 0d844d5f65: arc invalid: Face <id>: trimmed-rail boundary vertex <id> is <n> off the face's surface", async () => {
    await expectCleanReplay("draw/sheets", "0d844d5f65", CASE);
}, 120_000);
