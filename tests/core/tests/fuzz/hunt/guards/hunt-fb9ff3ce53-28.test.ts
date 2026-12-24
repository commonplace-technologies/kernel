// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 88's seed
// found. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A small cylinder subtracted from a three-quarter one, touching its wall
// from inside along a line. The small cylinder's top circle meets the big
// one's rim at a single point, where the rim's two edges and both halves
// of the circle leave along one line. The rim's other face is curved, so
// the fan sort had no flat sector for it and fell back to the tangent
// plane, where the tie kept insertion order: in the identity frame one half
// of the circle went outside the top face and stayed a wire (genus 0.5). A
// curved face on a solid's edge now holds a sector that takes no wire, and
// a wire leaving along a side of a flat face's wedge is inside where it
// bends into the wedge.
const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                2,
                0
            ],
            "radius": 6,
            "height": 3,
            "axis": 0,
            "wedge": 3,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": false,
            "at": [
                3,
                2,
                1
            ],
            "radius": 2,
            "height": 4,
            "axis": 0,
            "wedge": 0,
            "jitter": 0
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 2,
            "b": 1
        },
        {
            "op": "revolve",
            "inner": 0,
            "width": 3,
            "height": 5,
            "degrees": 360,
            "circle": false
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (circle tangent to a rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
