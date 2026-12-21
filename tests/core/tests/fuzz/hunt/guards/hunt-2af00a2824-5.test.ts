// Fifth guard file for fuzz hunt bucket 2af00a2824 (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket on run 57; the fix flipped it to `it`.
// A half cylinder cut by a larger cylinder, where its rim nearly touches the larger wall, is united
// back with the larger one. Its piece of the larger wall is laid on that wall whole (an overlap), and
// its wall's section of the larger wall is solved again beside it; near the touch the section bends
// sharply, so the 257-point polyline of the overlap's edge stood 4.9e-6 off the section, past the
// band, and the section was cut in as a second edge. The face never closed (`sew:open-boundary`) and
// the BSP fallback's faceted wall was 0.16% short. The cover test now reads the edge finer there.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [4, 2, 0], "radius": 3, "height": 5, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [3, 3, 3], "radius": 1, "height": 5, "axis": 1, "wedge": 1, "jitter": 3 },
        { "op": "combine", "kind": "intersect", "a": 31, "b": 10 },
        { "op": "combine", "kind": "unite", "a": 1, "b": 3 }
    ]
};

it("hunt bucket 2af00a2824 (run 57): combine volume: unite volume out of bounds", async () => {
    await expectCleanReplay("verbs/frame", "2af00a2824", CASE);
}, 120_000);
