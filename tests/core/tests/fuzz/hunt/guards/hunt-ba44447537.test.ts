// Guard for fuzz hunt bucket ba44447537.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "lines",
            "points": [
                [
                    1.1223999999999998,
                    3.5206,
                    2
                ],
                [
                    4,
                    6,
                    2
                ],
                [
                    5,
                    0,
                    2
                ],
                [
                    0,
                    0,
                    2
                ],
                [
                    1.1223999999999998,
                    3.5206,
                    2
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    0,
                    4,
                    0
                ],
                [
                    2,
                    4,
                    3
                ],
                [
                    3,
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
        },
        {
            "op": "lines",
            "points": [
                [
                    0,
                    4,
                    2
                ],
                [
                    4,
                    4,
                    2
                ],
                [
                    0,
                    0,
                    0
                ],
                [
                    1,
                    4,
                    2
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    0,
                    4,
                    2
                ],
                [
                    4,
                    4,
                    2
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

it("hunt bucket ba44447537: lines invalid: a line cuts a sheet that runs through the plane it was lifted off", async () => {
    await expectCleanReplay("draw/sheets", "ba44447537", CASE);
}, 120_000);
