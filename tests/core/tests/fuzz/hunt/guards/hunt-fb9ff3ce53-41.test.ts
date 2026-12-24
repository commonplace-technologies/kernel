// Guard for fuzz hunt bucket fb9ff3ce53, case 15 of the run-88 replay.
// It must replay clean.
// Two circle lofts whose top rims touch at one point: the curve their
// walls cross along rises to that point and touches both rims there. The
// rims touching at one point were read as one rim the walls share, so
// every point of the curve within rounding of it was refused, the curve
// was read off its chord there, and the solver refused the touch
// (unresolved-topology) in one frame. Rims that only touch, or cross,
// are no longer a shared rail.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
        "steps": [
            {
                "op": "box",
                "root": true,
                "at": [
                    0,
                    0,
                    1
                ],
                "size": [
                    2,
                    1,
                    2
                ],
                "turn": 2,
                "jitter": 4
            },
            {
                "op": "box",
                "root": true,
                "at": [
                    4,
                    1,
                    0
                ],
                "size": [
                    5,
                    5,
                    1
                ],
                "turn": 1,
                "jitter": 0
            },
            {
                "op": "loft",
                "size": [
                    1,
                    1,
                    3
                ],
                "top": [
                    -1,
                    -2,
                    1
                ],
                "turn": 3,
                "circle": true
            },
            {
                "op": "cylinder",
                "root": false,
                "at": [
                    4,
                    3,
                    2
                ],
                "radius": 4,
                "height": 3,
                "axis": 1,
                "wedge": 0,
                "jitter": 0
            },
            {
                "op": "loft",
                "size": [
                    4,
                    6,
                    3
                ],
                "top": [
                    -2,
                    -1,
                    3
                ],
                "turn": 3,
                "circle": true
            },
            {
                "op": "combine",
                "kind": "unite",
                "a": 6,
                "b": 24
            },
            {
                "op": "combine",
                "kind": "subtract",
                "a": 36,
                "b": 35
            },
            {
                "op": "combine",
                "kind": "unite",
                "a": 36,
                "b": 1
            },
            {
                "op": "fold",
                "size": [
                    5,
                    1,
                    0
                ],
                "crease": 3,
                "degrees": -45
            },
            {
                "op": "push",
                "face": 370,
                "steps": 3,
                "reach": 0
            }
        ]
    };

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a wall-by-wall curve touching two touching rims)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
