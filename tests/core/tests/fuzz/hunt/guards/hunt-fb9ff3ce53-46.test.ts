// Guard for fuzz hunt bucket fb9ff3ce53, case 19 of the seed-92 rerun.
// It must replay clean.
// A cut leaves a corner of a curved face's rim along the rim, so its
// tangent there ties with the rim's: the vertex sort placed it in the
// neighboring face's sector and the face it lies in was never divided
// (genus 0.5 after the imprint). It now goes the way it bends.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                4,
                2,
                5
            ],
            "radius": 3,
            "height": 3,
            "axis": 1,
            "wedge": 3,
            "jitter": 3
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                6,
                3,
                6
            ],
            "radius": 2,
            "height": 1,
            "axis": 0,
            "wedge": 3,
            "jitter": 2
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 48,
            "b": 1
        },
        {
            "op": "push",
            "face": 118,
            "steps": 5,
            "reach": 2
        },
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                3,
                6
            ],
            "size": [
                6,
                2,
                6
            ],
            "turn": 0,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                0,
                2,
                1
            ],
            "radius": 5,
            "height": 3,
            "axis": 0,
            "wedge": 3,
            "jitter": 4
        },
        {
            "op": "net",
            "size": [
                1,
                2,
                1
            ],
            "turn": 0
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 41,
            "b": 50
        },
        {
            "op": "push",
            "face": 5,
            "steps": -4,
            "reach": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a second cut leaving a rim corner along the rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
