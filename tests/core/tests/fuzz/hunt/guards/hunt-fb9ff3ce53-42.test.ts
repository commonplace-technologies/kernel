// Guard for fuzz hunt bucket fb9ff3ce53, case 14 of the run-88 replay.
// It must replay clean.
// A small cylinder whose cap a trimmed wall grazes: the wall dips 1e-6
// past the cap's rim and back over 2.5e-3. The curve the wall crosses the
// cylinder's side along leaves the side at the rim and comes back. Each
// of its two pieces was ended at the other's rim crossing (the step past
// the rim was solved onto the bound from its far side), so the pieces
// crossed, and the imprint left an open wire (genus 0.5) in one frame. A
// step past a bound now ends at the first crossing along it.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                5,
                2,
                3
            ],
            "radius": 3,
            "height": 3,
            "axis": 2,
            "wedge": 0,
            "jitter": 1
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                6,
                2,
                2
            ],
            "radius": 5,
            "height": 6,
            "axis": 0,
            "wedge": 3,
            "jitter": 3
        },
        {
            "op": "box",
            "root": true,
            "at": [
                4,
                0,
                3
            ],
            "size": [
                5,
                2,
                5
            ],
            "turn": 0,
            "jitter": 1
        },
        {
            "op": "offset",
            "mode": "move",
            "face": 134,
            "steps": -4,
            "reach": 2
        },
        {
            "op": "push",
            "face": 184,
            "steps": -1,
            "reach": 0
        },
        {
            "op": "skin",
            "a": 67,
            "b": 787
        },
        {
            "op": "offset",
            "mode": "inset",
            "face": 256,
            "steps": 1,
            "reach": 1
        },
        {
            "op": "combine",
            "kind": "intersect",
            "a": 46,
            "b": 50
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (a trimmed wall grazing a cylinder's rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 240_000);
