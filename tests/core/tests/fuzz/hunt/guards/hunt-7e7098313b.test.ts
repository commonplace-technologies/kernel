// Guard for fuzz hunt bucket 7e7098313b.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "lines",
            "points": [
                [
                    -2,
                    2.0412,
                    1
                ],
                [
                    2.2447999999999997,
                    2.0412,
                    1
                ],
                [
                    0,
                    0,
                    0
                ],
                [
                    0,
                    3,
                    0
                ],
                [
                    0,
                    2.0412,
                    1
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
                    2,
                    3,
                    1
                ],
                [
                    1,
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
                ]
            ]
        },
        {
            "op": "arc",
            "start": [
                -1.7552,
                2,
                1
            ],
            "through": [
                0.24,
                4.0412,
                1
            ],
            "end": [
                2.2447999999999997,
                2.0412,
                1
            ]
        }
    ]
};

it("hunt bucket 7e7098313b: arc invalid: HalfEdge <id>: arc does not end at its vertices", async () => {
    await expectCleanReplay("draw/sheets", "7e7098313b", CASE);
}, 120_000);
