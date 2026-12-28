// Guard for fuzz hunt bucket fb9ff3ce53, run 104 (seed 1280162129, case 57).
// It must replay clean.
// Refused in the moved frame: a rod united with a sliver of its own wall; the sliver's long, nearly
// straight ellipse edge was split 1.3e-4 from the point asked for.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                6,
                5
            ],
            "radius": 5,
            "height": 6,
            "axis": 1,
            "wedge": 0,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                5,
                2,
                5
            ],
            "radius": 2,
            "height": 3,
            "axis": 2,
            "wedge": 0,
            "jitter": 4
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 30,
            "b": 20
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 56,
            "b": 55
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 26,
            "b": 19
        },
        {
            "op": "push",
            "face": 51,
            "steps": 5,
            "reach": 1
        },
        {
            "op": "push",
            "face": 255,
            "steps": 1,
            "reach": 0
        },
        {
            "op": "net",
            "size": [
                6,
                6,
                6
            ],
            "turn": 3
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 15,
            "b": 35
        },
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                1,
                6
            ],
            "size": [
                2,
                1,
                5
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "push",
            "face": 294,
            "steps": -3,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 21,
            "b": 48
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a long, nearly straight ellipse split off its point)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
