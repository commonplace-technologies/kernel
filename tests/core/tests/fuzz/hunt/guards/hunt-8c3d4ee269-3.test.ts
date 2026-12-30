// Guard for fuzz hunt bucket 8c3d4ee269 (its third case, hunt run 107).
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
                    2,
                    0,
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
            "op": "arc",
            "start": [
                2,
                4,
                0
            ],
            "through": [
                2,
                0,
                1
            ],
            "end": [
                2,
                0,
                0
            ]
        },
        {
            "op": "arc",
            "start": [
                0,
                3,
                0
            ],
            "through": [
                2,
                0,
                0
            ],
            "end": [
                2,
                0,
                1
            ]
        }
    ]
};

it("hunt bucket 8c3d4ee269 (third case): an arc beside another arc of a circle in another plane makes no face between them", async () => {
    await expectCleanReplay("draw/sheets", "8c3d4ee269", CASE);
}, 120_000);
