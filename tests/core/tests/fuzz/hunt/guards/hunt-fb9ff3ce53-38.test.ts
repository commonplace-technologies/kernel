// Guard for fuzz hunt bucket fb9ff3ce53, case 2 of the run-88 replay.
// It must replay clean.
// A cylinder wall united with the cylinder ∩ box, whose faces lie on the
// wall: a flat face of the second operand cuts the wall in an ellipse from
// one corner of the face to another, the same stretch that the face's two
// edges meeting between those corners run along. The edges, laid on the
// wall by the overlap, cut it; the ellipse, solved again as one curve and
// covered by no one edge, was kept beside them as a second edge on the
// wall, with no partner on the other operand. A conic piece the overlap's
// edges cover end to end, as a path, is now dropped there too.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                0,
                5
            ],
            "radius": 4,
            "height": 6,
            "axis": 2,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                3,
                5
            ],
            "size": [
                2,
                1,
                2
            ],
            "turn": 1,
            "jitter": 1
        },
        {
            "op": "push",
            "face": 414,
            "steps": 4,
            "reach": 0
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 11,
            "b": 64
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 0,
            "b": 31
        },
        {
            "op": "push",
            "face": 172,
            "steps": 6,
            "reach": 0
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a section covered by two overlap edges end to end)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
