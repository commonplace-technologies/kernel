// Guard for fuzz hunt bucket fb9ff3ce53, run 112 (seed 1984778139, case 48).
// It must replay clean.
// Refused in some frames and not others: a ring's edge lying along the floor of the block cut from it left two
// wires there, end to end; only the one with a loose end was taken out, and the other was then left loose.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                1,
                4,
                2
            ],
            "size": [
                5,
                1,
                1
            ],
            "turn": 3,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                2,
                4,
                6
            ],
            "size": [
                2,
                2,
                2
            ],
            "turn": 3,
            "jitter": 3
        },
        {
            "op": "revolve",
            "inner": 2,
            "width": 3,
            "height": 1,
            "degrees": 90,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 53,
            "b": 27
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 42,
            "b": 37
        },
        {
            "op": "undo"
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 18,
            "b": 22
        },
        {
            "op": "skin",
            "a": 678,
            "b": 410
        },
        {
            "op": "net",
            "size": [
                4,
                6,
                3
            ],
            "turn": 1
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 63,
            "b": 64
        },
        {
            "op": "push",
            "face": 189,
            "steps": 5,
            "reach": 3
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 12,
            "b": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (wires along a touch taken out one by one)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
