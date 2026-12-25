// Guard for fuzz hunt bucket fb9ff3ce53, case 24 of the seed-92 rerun.
// It must replay clean.
// Refused at the imprint in one frame; it replays clean since the ruled
// trace ends a branch on a ruling two faces share, and takes the end
// rulings they share as curves, whole.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                6,
                1,
                2
            ],
            "radius": 6,
            "height": 3,
            "axis": 1,
            "wedge": 0,
            "jitter": 4
        },
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                4,
                1
            ],
            "size": [
                2,
                3,
                6
            ],
            "turn": 1,
            "jitter": 2
        },
        {
            "op": "loft",
            "size": [
                6,
                2,
                1
            ],
            "top": [
                0,
                2,
                3
            ],
            "turn": 2,
            "circle": false
        },
        {
            "op": "loft",
            "size": [
                1,
                2,
                3
            ],
            "top": [
                2,
                1,
                4
            ],
            "turn": 1,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 26,
            "b": 37
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 3,
            "b": 20
        },
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                5,
                4
            ],
            "size": [
                5,
                6,
                2
            ],
            "turn": 1,
            "jitter": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                6,
                1
            ],
            "size": [
                6,
                3,
                6
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "net",
            "size": [
                2,
                1,
                2
            ],
            "turn": 2
        },
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                1,
                6
            ],
            "size": [
                2,
                1,
                4
            ],
            "turn": 1,
            "jitter": 3
        },
        {
            "op": "sweep",
            "size": 1,
            "path": [
                [
                    -1,
                    0,
                    -3
                ]
            ],
            "circle": true
        },
        {
            "op": "push",
            "face": 318,
            "steps": -2,
            "reach": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (two ruled faces sharing an end ruling, second case)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
