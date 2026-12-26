// Guard for fuzz hunt bucket d51db0e2ea, thirteenth case: the case the fuzz hunt
// hit when it reopened the bucket on 2026-12-26, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [0, 4, 0], "radius": 3, "height": 1, "axis": 0, "wedge": 3, "jitter": 0 },
        { "op": "cylinder", "root": true, "at": [0, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "cylinder", "root": true, "at": [0, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 2, "jitter": 0 },
        { "op": "box", "root": true, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "offset", "mode": "move", "face": 0, "steps": -2, "reach": 3 },
        { "op": "loft", "size": [5, 4, 5], "top": [2, -2, 3], "turn": 2, "circle": false },
        { "op": "combine", "kind": "intersect", "a": 25, "b": 48 }
    ]
};

for (const target of ["verbs/random", "verbs/frame"]) {
    it(`hunt bucket d51db0e2ea (${target}): combine measure: kernel volume <n> but the surface encloses <n>`, async () => {
        await expectCleanReplay(target, "d51db0e2ea", CASE);
    }, 300_000);
}
