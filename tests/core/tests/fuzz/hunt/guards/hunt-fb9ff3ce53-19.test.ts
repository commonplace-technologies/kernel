// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 78 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Cylinder wedges, a revolve of a circle (270°) and a pushed box, then a
// subtract: an island the cut leaves on one of the revolve's patches, read
// by rule 8d against the patch's planar corner polygon, fell outside it, as
// in guard -18. A patch face's outline is now read in its own (u, v).
const CASE: unknown = {
    "steps": [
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
            "wedge": 2,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                0,
                0
            ],
            "radius": 1,
            "height": 1,
            "axis": 0,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                4,
                2
            ],
            "radius": 1,
            "height": 2,
            "axis": 2,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "revolve",
            "inner": 2,
            "width": 4,
            "height": 3,
            "degrees": 270,
            "circle": true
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
            "op": "push",
            "face": 227,
            "steps": -6,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 54,
            "b": 13
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-19): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
