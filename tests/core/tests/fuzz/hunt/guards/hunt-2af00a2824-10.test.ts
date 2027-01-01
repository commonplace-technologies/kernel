// Tenth guard file for fuzz hunt bucket 2af00a2824 (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket in run 115. A round part along x is
// mirrored in a y plane as a copy "just past" its far side; the fuzzer read that side off the part's
// vertices, which all lie on its seam line on the axis plane, so the copy landed exactly on the part.
// Two coincident shells bound the part's volume twice, and the Unite that followed (right: it bounds
// the part once) looked to have lost volume. The fuzzer now reads the far side off the mesh's box,
// which takes in the round edges' bulge.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                1,
                1,
                1
            ],
            "turn": 1,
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
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "mirror",
            "solid": 55,
            "axis": 1,
            "by": [
                4,
                3,
                3
            ],
            "copy": true,
            "gap": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 28,
            "b": 2
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 56,
            "b": 40
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 3,
            "b": 55
        }
    ]
};

it("hunt bucket 2af00a2824 (tenth cause): combine volume: unite volume out of bounds", async () => {
    await expectCleanReplay("verbs/random", "2af00a2824", CASE);
}, 120_000);
