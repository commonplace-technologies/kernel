// Guard for fuzz hunt bucket d51db0e2ea, fifteenth case: the case the fuzz hunt
// hit when it reopened the bucket on 2027-01-01, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
// A quarter cylinder united with a swept block leaves the block's flat face with two holes that
// meet at the cylinder's corner, one ring through it twice; the render clip lost one of them.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                2,
                5,
                2
            ],
            "radius": 1,
            "height": 1,
            "axis": 1,
            "wedge": 3,
            "jitter": 1
        },
        {
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    3,
                    2,
                    2
                ],
                [
                    2,
                    2,
                    1
                ],
                [
                    -2,
                    2,
                    -3
                ]
            ],
            "circle": false
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 0
        }
    ]
};

for (const target of ["verbs/random", "verbs/frame"]) {
    it(`hunt bucket d51db0e2ea (${target}): combine measure: kernel volume <n> but the surface encloses <n>`, async () => {
        await expectCleanReplay(target, "d51db0e2ea", CASE);
    }, 300_000);
}
