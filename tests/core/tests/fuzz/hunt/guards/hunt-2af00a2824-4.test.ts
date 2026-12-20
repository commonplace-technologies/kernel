// Fourth guard for fuzz hunt bucket 2af00a2824 (the bucket came back after its third fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket on run 51; the fix flipped it to `it`.
// A box turned 30 degrees, its top 3e-7 above a cylinder's axis plane, so the top meets the wall
// along the wall's seam ruling. The box's side plane cuts the wall in an ellipse that ends at that
// corner, read 3e-7 across the seam: the imprint took the stretch for one crossing the seam
// (wraps-band), the exact unite refused, and the BSP fallback kept the wall faceted, 0.16% short.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": false, "at": [1, 0, 0], "size": [1, 2, 1], "turn": 1, "jitter": 3 },
        { "op": "cylinder", "root": false, "at": [0, 0, 1], "radius": 3, "height": 1, "axis": 1, "wedge": 0, "jitter": 0 },
        { "op": "combine", "kind": "intersect", "a": 0, "b": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket 2af00a2824 (fourth case): combine volume: unite volume out of bounds", async () => {
    await expectCleanReplay("verbs/frame", "2af00a2824", CASE);
}, 120_000);
