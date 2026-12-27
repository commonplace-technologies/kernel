// Guard for fuzz hunt bucket 8c3d4ee269 (its second case, hunt run 101), written from a local seed-101 hunt.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8c3d4ee269 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "lines",
            "points": [
                [
                    0,
                    0,
                    0
                ],
                [
                    5,
                    4,
                    0
                ],
                [
                    3,
                    5,
                    0
                ],
                [
                    2,
                    4,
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
                    2,
                    0,
                    0
                ],
                [
                    2,
                    5,
                    0
                ]
            ]
        },
        {
            "op": "lines",
            "points": [
                [
                    2,
                    4,
                    0
                ],
                [
                    5,
                    4,
                    0
                ],
                [
                    2,
                    0,
                    1
                ],
                [
                    2,
                    4,
                    0
                ]
            ]
        },
        {
            "op": "arc",
            "start": [
                2,
                4,
                0
            ],
            "through": [
                2,
                4.5,
                0
            ],
            "end": [
                3,
                3,
                0
            ]
        }
    ]
};

it("hunt bucket 8c3d4ee269 (second case): an arc along two edges of a bent face does not divide it", async () => {
    await expectCleanReplay("draw/sheets", "8c3d4ee269", CASE);
}, 120_000);
