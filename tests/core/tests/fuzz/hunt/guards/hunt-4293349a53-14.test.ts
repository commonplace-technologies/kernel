// Guard for fuzz hunt bucket 4293349a53, the shrunk case run 78 hit on main.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Two boxes united, a skin between them, then a move and two pushes, and
// the solid intersected with the skin's solid. The exact engine refuses
// both ways round: one way a seam's two kept halves run the same way
// (`sew:seam-sense`), the other way seams cross where the solids touch
// (`sew:seams-cross`). The Boolean asked both orders, but said the first
// order's refusal: `exact-refused` one way, `non-manifold-result` the
// other. It now reads both codes in one order, so both orders refuse in
// the same words.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                2,
                0
            ],
            "size": [
                2,
                2,
                5
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                0,
                0
            ],
            "size": [
                2,
                2,
                2
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 1,
            "b": 0
        },
        {
            "op": "skin",
            "a": 971,
            "b": 124
        },
        {
            "op": "move",
            "solid": 1,
            "turn": 0,
            "by": [
                -1,
                1,
                0
            ],
            "scale": false
        },
        {
            "op": "push",
            "face": 512,
            "steps": -2,
            "reach": 0
        },
        {
            "op": "push",
            "face": 490,
            "steps": 6,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 54,
            "b": 18
        }
    ]
};

it("hunt bucket 4293349a53 (-14): combine frame: combine/frame:order", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE);
}, 120_000);
