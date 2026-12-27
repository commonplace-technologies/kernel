// Guard for fuzz hunt bucket dc3eac2a97 (its case from hunt run 101, on the issue).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: dc3eac2a97 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "lines",
            "points": [
                [
                    2,
                    4,
                    0
                ],
                [
                    1,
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
                    0,
                    0
                ],
                [
                    0,
                    4,
                    0
                ],
                [
                    3,
                    4,
                    0
                ],
                [
                    0,
                    5,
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
                    2,
                    3.1224,
                    -0.4794
                ],
                [
                    2,
                    7.510400000000001,
                    1.9176
                ],
                [
                    2,
                    0,
                    1
                ],
                [
                    2,
                    0,
                    1
                ],
                [
                    2,
                    3.1224,
                    -0.4794
                ]
            ]
        },
        {
            "op": "arc",
            "start": [
                0,
                0,
                0
            ],
            "through": [
                0,
                1,
                0
            ],
            "end": [
                6,
                4,
                0
            ]
        },
        {
            "op": "arc",
            "start": [
                6,
                4,
                0
            ],
            "through": [
                1,
                0,
                0
            ],
            "end": [
                2,
                4,
                0
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    0,
                    0,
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
                ],
                [
                    0,
                    -1,
                    0
                ]
            ]
        }
    ]
};

it("hunt bucket dc3eac2a97 (hunt run 101): a digon beside a face winds against it", async () => {
    await expectCleanReplay("draw/sheets", "dc3eac2a97", CASE);
}, 120_000);
