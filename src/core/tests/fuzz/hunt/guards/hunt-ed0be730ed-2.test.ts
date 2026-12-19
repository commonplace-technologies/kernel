// Second guard file for fuzz hunt bucket ed0be730ed (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: ed0be730ed -->
// The case is the one the hunt's triage printed for the bucket on run 51; the fix flipped it to `it`.
// A half cylinder lies inside a larger one, its corner edge on the larger wall. The exact engine
// refused (the result would keep surface on both sides of that line, `sew:line-contact`); the BSP
// fallback's chords let the half cylinder poke through the faceted wall, the re-fit could not put
// the wall back, and the faceted result was 0.16% short. That fallback was then refused as the
// result touching itself along the line; since kernel issue 627 the exact engine keeps the touch,
// never shared, as at a point.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [0, 1, 4], "radius": 5, "height": 3, "axis": 1, "wedge": 0, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [1, 0, 2], "radius": 1, "height": 1, "axis": 1, "wedge": 1, "jitter": 0 },
        { "op": "combine", "kind": "subtract", "a": 0, "b": 0 }
    ]
};

it("hunt bucket ed0be730ed (run 51): combine volume: subtract volume out of bounds", async () => {
    await expectCleanReplay("verbs/random", "ed0be730ed", CASE);
}, 120_000);
