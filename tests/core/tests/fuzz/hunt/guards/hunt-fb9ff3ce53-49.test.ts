// Guard for fuzz hunt bucket fb9ff3ce53, case 10 of the seed-92 rerun.
// It must replay clean.
// Refused after the imprint (genus 0.5) in one frame; it replays clean
// since a cut leaving a corner along a face edge is placed in the face it
// bends into.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                2,
                1
            ],
            "radius": 3,
            "height": 1,
            "axis": 1,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                6,
                0,
                0
            ],
            "radius": 1,
            "height": 6,
            "axis": 1,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 319,
            "steps": 6,
            "reach": 0
        },
        {
            "op": "loft",
            "size": [
                2,
                6,
                3
            ],
            "top": [
                -2,
                -2,
                2
            ],
            "turn": 2,
            "circle": true
        },
        {
            "op": "loft",
            "size": [
                6,
                3,
                1
            ],
            "top": [
                -1,
                1,
                3
            ],
            "turn": 3,
            "circle": false
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 1,
            "height": 1,
            "degrees": 270,
            "circle": false
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 8,
            "b": 6
        },
        {
            "op": "push",
            "face": 379,
            "steps": -2,
            "reach": 3
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 51,
            "b": 7
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                5,
                6
            ],
            "radius": 5,
            "height": 6,
            "axis": 2,
            "wedge": 3,
            "jitter": 1
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut leaving a corner along a face edge, third case)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
