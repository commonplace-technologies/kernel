// Guard for fuzz hunt bucket fb9ff3ce53, run 81's frame case k3.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder beside a box, united, the top pushed a micron, then the box
// subtracted twice. The cylinder is a quarter of its radius from the box,
// but in a turned frame their axis-aligned boxes met, so the box was cut
// with the cylinder at the coarser weld of both (the micron slab dropped)
// in one frame and alone at its own (the slab kept) in the other; the
// second subtraction then answered in one frame only. Shells are now
// grouped by their distance (`ShellReach.ts`), the same in every frame.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                -1,
                0,
                0
            ],
            "radius": 1,
            "height": 1,
            "axis": 0,
            "wedge": 0,
            "jitter": 0
        },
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
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 0
        },
        {
            "op": "push",
            "face": 1,
            "steps": 2,
            "reach": 3
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 0,
            "b": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-21): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
