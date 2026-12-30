// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 5781434, case 5).
// It must replay clean.
// Refused in some frames and not others: the end of a turned tube inscribed in a round wall, touching
// it at one point. The face x face solve of the touch traced a curve 1e-4 long about the point, off
// both surfaces by about the square root of its error, with no exact form (surface-kind-unsupported);
// it lies inside the lens a tangency hides, so it is a point touch and nothing is cut there.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                4,
                0,
                0
            ],
            "radius": 2,
            "height": 3,
            "axis": 2,
            "wedge": 3,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                4,
                4
            ],
            "radius": 6,
            "height": 5,
            "axis": 1,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 60,
            "b": 1
        },
        {
            "op": "undo"
        },
        {
            "op": "undo"
        },
        {
            "op": "offset",
            "mode": "wall",
            "face": 126,
            "steps": 0,
            "reach": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 61,
            "b": 60
        },
        {
            "op": "revolve",
            "inner": 3,
            "width": 2,
            "height": 1,
            "degrees": 270,
            "circle": true
        },
        {
            "op": "imprint",
            "a": 30,
            "b": 4
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 62,
            "b": 48
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 6,
            "b": 6
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a tube's end touching a round wall at one point)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
