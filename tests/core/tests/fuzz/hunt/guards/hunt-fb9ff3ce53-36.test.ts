// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// Case 5 of run 88's frame replay. A march walk that started on a face's
// edge took a step past a short stretch of the curve inside the face and
// out across the same edge, and the boundary end it found was the edge
// point it stood on: the stretch was lost in one frame, and the imprint
// refused seams-do-not-divide. The walk now steps nearer instead (guard 35
// has the other half of this family).
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                1,
                2,
                0
            ],
            "radius": 5,
            "height": 2,
            "axis": 1,
            "wedge": 3,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                5,
                1
            ],
            "size": [
                1,
                6,
                2
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 446,
            "steps": 1,
            "reach": 1
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 3,
            "height": 3,
            "degrees": 360,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 1,
            "b": 10
        },
        {
            "op": "skin",
            "a": 10,
            "b": 274
        },
        {
            "op": "box",
            "root": true,
            "at": [
                5,
                3,
                2
            ],
            "size": [
                5,
                4,
                4
            ],
            "turn": 2,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 21,
            "b": 39
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 60,
            "b": 49
        },
        {
            "op": "box",
            "root": true,
            "at": [
                0,
                4,
                6
            ],
            "size": [
                6,
                2,
                3
            ],
            "turn": 0,
            "jitter": 4
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a walk ending where it started)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
