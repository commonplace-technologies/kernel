// Guard for fuzz hunt bucket fb9ff3ce53, run 115 (the shrunk case).
// It must replay clean.
// Refused in some frames and not others: a loft's wall section touches the box's top edge within the tolerance,
// and the cut curve stands still at the touch (a seam crossing). The roots of the touch were not joined (halfway
// along both parameters the section was still at the touch, off the edge's halfway point) and then read as a
// curve standing still between two roots, so they never settled into one touch.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                4,
                0,
                0
            ],
            "size": [
                3,
                4,
                3
            ],
            "turn": 0,
            "jitter": 3
        },
        {
            "op": "loft",
            "size": [
                5,
                5,
                6
            ],
            "top": [
                0,
                0,
                3
            ],
            "turn": 0,
            "circle": true
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 19,
            "b": 10
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a touch beside a still span of the cut)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
