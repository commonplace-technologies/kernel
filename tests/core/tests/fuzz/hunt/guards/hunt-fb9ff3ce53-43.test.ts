// Guard for fuzz hunt bucket fb9ff3ce53, case 0 of the run-88 replay.
// It must replay clean.
// A ruled wall whose curve with a trimmed wall runs along the trimmed
// wall's edge with a flat face, for about 2 units. The march steps a hair
// past that edge again and again, and the solve onto the edge from the
// step's crossing failed, so the walks did not end there, and the imprint left seams
// that did not divide a face (seams-do-not-divide) in one frame. Where
// that solve fails, a root solved from a point earlier in the step now
// ends the walk.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                5,
                1
            ],
            "size": [
                4,
                1,
                3
            ],
            "turn": 2,
            "jitter": 4
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                6,
                2
            ],
            "size": [
                3,
                4,
                3
            ],
            "turn": 0,
            "jitter": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                1,
                6,
                5
            ],
            "size": [
                1,
                1,
                5
            ],
            "turn": 1,
            "jitter": 1
        },
        {
            "op": "push",
            "face": 2,
            "steps": -6,
            "reach": 1
        },
        {
            "op": "loft",
            "size": [
                2,
                5,
                2
            ],
            "top": [
                2,
                0,
                2
            ],
            "turn": 2,
            "circle": false
        },
        {
            "op": "net",
            "size": [
                5,
                1,
                5
            ],
            "turn": 3
        },
        {
            "op": "push",
            "face": 306,
            "steps": -2,
            "reach": 2
        },
        {
            "op": "loft",
            "size": [
                6,
                4,
                5
            ],
            "top": [
                1,
                1,
                4
            ],
            "turn": 1,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 59,
            "b": 53
        },
        {
            "op": "push",
            "face": 268,
            "steps": -6,
            "reach": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a section curve grazing a rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
