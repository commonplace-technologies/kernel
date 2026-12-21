// Eighth guard file for fuzz hunt bucket 2af00a2824 (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket in run 73. A box and a cylinder are
// intersected, the piece's cylinder wall is pushed out by a millionth of a step (1.5e-6), and the piece
// is united with the cylinder it was cut from. The two walls are coaxial, 1.5e-6 apart: one surface in
// the imprint's band. The ruled trace read them apart, and the parallel-rulings solve found a tangent
// ruling at every sample of the section (67) and no overlap, so the imprint refused the pair as a
// missed overlap and the BSP fallback's faceted wall was 0.15% short. Parallel rail pairs whose
// sections lie within the band along a stretch are now read as overlapping.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": false, "at": [2, 5, 3], "size": [3, 2, 2], "turn": 2, "jitter": 0 },
        { "op": "cylinder", "root": true, "at": [4, 3, 4], "radius": 5, "height": 4, "axis": 2, "wedge": 0, "jitter": 0 },
        { "op": "box", "root": true, "at": [4, 0, 2], "size": [1, 2, 5], "turn": 3, "jitter": 0 },
        { "op": "combine", "kind": "intersect", "a": 0, "b": 0 },
        { "op": "push", "face": 499, "steps": 3, "reach": 3 },
        { "op": "offset", "mode": "move", "face": 98, "steps": 5, "reach": 2 },
        { "op": "combine", "kind": "unite", "a": 5, "b": 13 }
    ]
};

it("hunt bucket 2af00a2824: combine volume: unite volume out of bounds (run 73)", async () => {
    await expectCleanReplay("verbs/frame", "2af00a2824", CASE);
}, 120_000);
