// Sixth guard file for fuzz hunt bucket 2af00a2824 (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket on run 66; the fix flipped it to `it`.
// A box turned 30 degrees stands 3e-7 above the line a cylinder lying along y rests on, so its bottom
// cuts a strip 1.5e-3 wide off the wall. The box's edge across the strip's far end slants across the
// wall's rulings, a chord whose sag the weld hides: a seam with no edge of the wall under it, as only a
// chord square to the axis took the wall's circle. The unite was refused (`imprint:unpartnered`), and
// the BSP fallback's faceted wall left the next unite with the cylinder 0.15% short. The wall now takes
// the ellipse the box's side plane cuts from it through the chord's ends.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": true, "at": [1, 3, 2], "radius": 4, "height": 5, "axis": 2, "wedge": 0, "jitter": 0 },
        { "op": "box", "root": false, "at": [1, 5, 0], "size": [1, 2, 1], "turn": 1, "jitter": 3 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket 2af00a2824: combine volume: unite volume out of bounds (run 66)", async () => {
    await expectCleanReplay("verbs/frame", "2af00a2824", CASE);
}, 120_000);
