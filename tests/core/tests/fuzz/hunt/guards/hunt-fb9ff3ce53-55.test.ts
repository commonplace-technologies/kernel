// Guard for fuzz hunt bucket fb9ff3ce53, case 15 of the seed-92 rerun.
// It must replay clean.
// Refused at the imprint in one frame; it replays clean since the kernel
// ends a ruled trace on a shared end ruling where the solves near it stop settling.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                6,
                2,
                1
            ],
            "size": [
                3,
                5,
                1
            ],
            "turn": 3,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                1,
                1,
                2
            ],
            "size": [
                4,
                2,
                1
            ],
            "turn": 3,
            "jitter": 0
        },
        {
            "op": "loft",
            "size": [
                1,
                5,
                5
            ],
            "top": [
                -2,
                1,
                3
            ],
            "turn": 1,
            "circle": false
        },
        {
            "op": "loft",
            "size": [
                3,
                1,
                4
            ],
            "top": [
                -2,
                1,
                4
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 45,
            "b": 3
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a line crossing two twisted boxes from an end ruling they share)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
