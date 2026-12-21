// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 81 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a revolve of a circle (270°), then the unite undone and
// the box subtracted from the revolve. A corner of the box pokes through one
// of the revolve's patches and leaves an island on it. Rule 8d read the
// island against the patch's corner polygon: the four corners of a patch of
// a surface of revolution lie in one plane (an isosceles trapezoid), the
// patch bulges off it, and the island in the bulge read as outside the
// face, so the exact Boolean refused every frame and the faceted fallback
// answered in some frames only. A patch face's outline is now read in its
// own (u, v).
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                3,
                2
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
            "op": "revolve",
            "inner": 2,
            "width": 3,
            "height": 3,
            "degrees": 270,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 4
        },
        {
            "op": "undo"
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 41,
            "b": 42
        }
    ]
};

it("hunt bucket fb9ff3ce53 (-18): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
