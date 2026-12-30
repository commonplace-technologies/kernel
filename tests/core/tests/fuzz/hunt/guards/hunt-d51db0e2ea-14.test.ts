// Guard for fuzz hunt bucket d51db0e2ea, fourteenth case: the case the fuzz hunt
// hit when it reopened the bucket on 2026-12-30, as its triage log printed it.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d51db0e2ea -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [2, 0, 0], "radius": 1, "height": 1, "axis": 0, "wedge": 2, "jitter": 2 },
        { "op": "loft", "size": [2, 4, 3], "top": [2, 0, 0], "turn": 1, "circle": false },
        { "op": "combine", "kind": "intersect", "a": 0, "b": 0 }
    ]
};

for (const target of ["verbs/random", "verbs/frame"]) {
    it(`hunt bucket d51db0e2ea (${target}): combine measure: kernel volume <n> but the surface encloses <n>`, async () => {
        await expectCleanReplay(target, "d51db0e2ea", CASE);
    }, 300_000);
}
