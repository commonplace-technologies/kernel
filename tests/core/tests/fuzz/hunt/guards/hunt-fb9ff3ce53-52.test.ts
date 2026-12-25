// Guard for fuzz hunt bucket fb9ff3ce53, case 22 of the seed-92 rerun.
// It must replay clean.
// Refused at the imprint in one frame; it replays clean since the ruled
// trace ends a branch on a ruling two faces share, and takes the end
// rulings they share as curves, whole.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                2,
                6
            ],
            "size": [
                2,
                1,
                5
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                2,
                5
            ],
            "size": [
                2,
                4,
                1
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "loft",
            "size": [
                1,
                3,
                3
            ],
            "top": [
                0,
                1,
                3
            ],
            "turn": 2,
            "circle": false
        },
        {
            "op": "loft",
            "size": [
                6,
                3,
                4
            ],
            "top": [
                0,
                0,
                4
            ],
            "turn": 2,
            "circle": true
        },
        {
            "op": "push",
            "face": 503,
            "steps": 5,
            "reach": 3
        },
        {
            "op": "push",
            "face": 220,
            "steps": 3,
            "reach": 0
        },
        {
            "op": "loft",
            "size": [
                5,
                2,
                2
            ],
            "top": [
                0,
                1,
                1
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 80,
            "steps": 0,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 39,
            "b": 2
        },
        {
            "op": "push",
            "face": 115,
            "steps": -2,
            "reach": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (two ruled faces sharing an end ruling, first case)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
