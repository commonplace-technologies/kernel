// Guard for fuzz hunt bucket 601336d9b9 (sixth cause, local revolve-push hunt seed 82): a revolve's
// curved wall, cut by a first push, pushed in. Its top and bottom are ruled faces between two arcs in one plane, which
// the trimmed-rail offset did not read as flat: it built a new wall in each of their planes instead of sliding their
// edge, and the two faces lay folded on each other (rule 20).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 601336d9b9 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "revolve",
            "inner": 1,
            "width": 2,
            "height": 2,
            "degrees": 1,
            "circle": false
        },
        {
            "op": "push",
            "face": 0,
            "steps": -1,
            "reach": 0
        },
        {
            "op": "push",
            "face": 1,
            "steps": -1,
            "reach": 0,
            "near": false
        }
    ]
};

it("hunt bucket 601336d9b9 (6): push suspect-refusal: push/offset.invalid-result", async () => {
    await expectCleanReplay("verbs/revolve-push", "601336d9b9", CASE);
}, 120_000);
