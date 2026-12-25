// Guard for fuzz hunt bucket fb9ff3ce53, case 8 of the seed-92 rerun.
// It must replay clean.
// A box corner pokes through a loft's round wall just under its top rim,
// one box edge lying in the plane of the top cap. Where that edge crosses
// the rim, the box's cut on the wall leaves the rim's corner along the rim
// itself, bending down the wall only at second order. The vertex sort
// placed the cut on the cap's side of the rim, so the three cuts round the
// poke never closed a face (genus 0.5 after the imprint). A cut leaving a
// corner along a side of a curved face's wedge now goes the way it bends.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                2,
                2
            ],
            "radius": 4,
            "height": 1,
            "axis": 1,
            "wedge": 3,
            "jitter": 1
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                1,
                2
            ],
            "size": [
                5,
                1,
                1
            ],
            "turn": 0,
            "jitter": 3
        },
        {
            "op": "loft",
            "size": [
                3,
                2,
                3
            ],
            "top": [
                -1,
                -1,
                3
            ],
            "turn": 1,
            "circle": true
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
                1,
                1,
                6
            ],
            "turn": 3,
            "jitter": 1
        },
        {
            "op": "push",
            "face": 293,
            "steps": 2,
            "reach": 1
        },
        {
            "op": "push",
            "face": 186,
            "steps": -1,
            "reach": 3
        },
        {
            "op": "push",
            "face": 156,
            "steps": 2,
            "reach": 1
        },
        {
            "op": "box",
            "root": false,
            "at": [
                0,
                1,
                1
            ],
            "size": [
                6,
                5,
                3
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "imprint",
            "a": 511,
            "b": 201
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 2,
            "b": 32
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 47,
            "b": 33
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut leaving a rim corner along the rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
