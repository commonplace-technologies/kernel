// Guard for fuzz hunt bucket fb9ff3ce53, the shrunk case run 78 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder less a box whose side is tangent to its wall, united with the
// cylinder again. The cuts on the wall meet at the bottom of the wall in
// three wires; with no loop there yet, the fan sort turned them about the
// plane of their chords, the opposite way to the wall's own normal. Once
// two of them cut the wall, the third was filed in the wrong part: the
// wall was never divided by it, and the unmoved operand read Euler genus
// 0.5 (a moved copy answered). Wires drawn into a curved face now turn
// about its front normal.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                4,
                3,
                5
            ],
            "radius": 2,
            "height": 5,
            "axis": 2,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                2,
                4
            ],
            "size": [
                5,
                5,
                2
            ],
            "turn": 3,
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

it("hunt bucket fb9ff3ce53 (-16): combine frame: combine/frame:motion", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
