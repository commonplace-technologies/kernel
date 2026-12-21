// Guard for fuzz hunt bucket d288001ffe, seventh cause (hunt run 33, verbs/random).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// A quarter cylinder pushed in to a sliver, then its flat side pulled out:
// the slide carried the corner round the cap's arc past the sliver's far
// side, so each three-edge cap crossed itself. Rule 8g read no three-edge
// loop, so the slide was kept.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                0,
                0
            ],
            "radius": 4,
            "height": 1,
            "axis": 0,
            "wedge": 2,
            "jitter": 0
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
            "height": 1,
            "axis": 0,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 6,
            "steps": -3,
            "reach": 1
        },
        {
            "op": "push",
            "face": 7,
            "steps": 3,
            "reach": 1
        }
    ]
};

it("hunt bucket d288001ffe: push measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d288001ffe", CASE);
}, 120_000);
