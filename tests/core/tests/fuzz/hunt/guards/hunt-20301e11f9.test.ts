// Guard for fuzz hunt bucket 20301e11f9.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "lines",
            "points": [
                [
                    3,
                    1,
                    0
                ],
                [
                    5,
                    3,
                    0
                ],
                [
                    5,
                    3,
                    0
                ],
                [
                    0,
                    0,
                    -1
                ],
                [
                    3,
                    1,
                    0
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    3,
                    1,
                    0
                ],
                [
                    3,
                    2,
                    0
                ],
                [
                    0,
                    0,
                    -1
                ],
                [
                    0,
                    0,
                    0
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    3,
                    1,
                    0
                ],
                [
                    6,
                    3,
                    0
                ],
                [
                    0,
                    4,
                    0
                ],
                [
                    3,
                    1,
                    0
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    3,
                    1,
                    0
                ],
                [
                    5,
                    3,
                    0
                ],
                [
                    5,
                    3,
                    1
                ],
                [
                    0,
                    1,
                    0
                ],
                [
                    3,
                    1,
                    0
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    3,
                    1,
                    0
                ],
                [
                    6,
                    4,
                    0
                ],
                [
                    0,
                    0,
                    0
                ],
                [
                    0,
                    0,
                    0
                ]
            ]
        }
    ]
};

it("hunt bucket 20301e11f9: lines invalid: a line cuts a sheet that was lifted off the plane, and a healed split leaves the wrong surface", async () => {
    await expectCleanReplay("draw/sheets", "20301e11f9", CASE);
}, 120_000);
