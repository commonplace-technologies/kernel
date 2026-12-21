// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 81 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two crossed cylinders: (A less B) united with B. B's wall lies on the
// wall the first Boolean left in A less B, so its section runs along the
// crease where two of A less B's faces meet, and two face pairs solve it:
// once whole, as the edge the overlap lays on B's wall, and once in pieces.
// The pieces were dropped only where every face holding them had the
// whole one over them, and on A less B, where the crease already is, none
// had; the corner box that read whether the cover reached the wall was
// also only the two ends of its seam. So B's wall got the section twice,
// one copy as wires, and the sew found it with no partner (unmoved only:
// a moved copy answered). A covered piece now goes from each face where
// its cover lies, and a curved face is boxed by its edges' samples.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                0,
                4
            ],
            "radius": 3,
            "height": 5,
            "axis": 1,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                6,
                1,
                2
            ],
            "radius": 5,
            "height": 1,
            "axis": 2,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 0,
            "b": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-17): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
