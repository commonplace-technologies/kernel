// Guard for fuzz hunt bucket fb9ff3ce53, run 88's shrunk case. It must
// replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box and a three-quarter cylinder, united. The box's upright corner edge
// lies 1e-6 outside the cylinder's end cap, within the weld, so the imprint
// cut the cap along it. One box face's ellipse on the cylinder wall ended on
// the cap, the other's at the corner: 3.8e-6 apart, each within the weld of
// the corner they stand for but past one weld from each other. The vertex
// was neither moved nor given the gap as its tolerance, so the exact engine
// refused in every frame, and the fallback's re-fit put the curved faces
// back in the moved frame only. A gap up to two welds now stays as the
// vertex's tolerance (ADR-126 D8).
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                1,
                5
            ],
            "size": [
                2,
                6,
                2
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                5,
                5
            ],
            "radius": 3,
            "height": 3,
            "axis": 1,
            "wedge": 3,
            "jitter": 3
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (corner edge within the weld of an end cap)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
