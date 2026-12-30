// Guard for fuzz hunt bucket fb9ff3ce53, run 110 (seed 799212429, case 30).
// It must replay clean.
// Refused in some frames and not others: two half cylinders touching at a point of one's edge, where
// two branches of their section curve cross. One wall's edge, read at that point, ran onto the other
// branch, so a cut beginning on it 2.7e-5 from the point was taken as meeting that edge at its own start;
// no vertex of the face lay there, the cut was dropped, and its partner went unpaired (imprint:unpartnered).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                0,
                4
            ],
            "radius": 5,
            "height": 4,
            "axis": 2,
            "wedge": 1,
            "jitter": 2
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                4,
                1,
                5
            ],
            "radius": 3,
            "height": 4,
            "axis": 1,
            "wedge": 1,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 3,
            "b": 63
        },
        {
            "op": "push",
            "face": 182,
            "steps": -4,
            "reach": 0
        },
        {
            "op": "push",
            "face": 390,
            "steps": 2,
            "reach": 3
        },
        {
            "op": "skin",
            "a": 506,
            "b": 41
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a cut beginning where two branches of a section cross)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
