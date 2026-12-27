// Guard for fuzz hunt bucket fb9ff3ce53, case 4 of the seed-92 rerun.
// It must replay clean.
// Refused in the moved frame: a cut curve touching a rim circle tangentially, within the
// tolerance over a stretch, was read as roots that never settled.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "size": [
                6,
                3,
                1
            ],
            "turn": 3,
            "jitter": 1
        },
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                0,
                2
            ],
            "size": [
                4,
                6,
                2
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "undo"
        },
        {
            "op": "push",
            "face": 378,
            "steps": 5,
            "reach": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 60,
            "b": 17
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 4,
            "height": 4,
            "degrees": 270,
            "circle": false
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                1,
                2
            ],
            "radius": 6,
            "height": 3,
            "axis": 2,
            "wedge": 1,
            "jitter": 4
        },
        {
            "op": "loft",
            "size": [
                3,
                5,
                1
            ],
            "top": [
                0,
                -1,
                4
            ],
            "turn": 1,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 30,
            "b": 43
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                5,
                4
            ],
            "radius": 3,
            "height": 1,
            "axis": 0,
            "wedge": 0,
            "jitter": 3
        },
        {
            "op": "push",
            "face": 131,
            "steps": 0,
            "reach": 2
        },
        {
            "op": "push",
            "face": 106,
            "steps": 2,
            "reach": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut curve touching a rim circle tangentially)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
