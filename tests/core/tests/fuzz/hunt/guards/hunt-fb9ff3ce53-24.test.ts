// Guard for fuzz hunt bucket fb9ff3ce53, a case a replay of run 85's seed
// found on main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a cylinder, a quarter-turn revolve from it, minus a box.
// The intersection of the cylinder's wall and the revolve's patch was traced
// to the patch's edge; near the wall's seam the last step's Newton–Raphson
// solve on that edge reached a second crossing, 0.16 away and 64 degrees off
// the curve. In the moved frame the curve's last span then left the patch,
// no exact curve was fitted to it, and the exact engine refused. A long last
// span must now run along the curve, or the step is halved.
const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                1,
                2
            ],
            "size": [
                1,
                2,
                2
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                -1,
                2
            ],
            "radius": 4,
            "height": 6,
            "axis": 2,
            "wedge": 0,
            "jitter": 4
        },
        {
            "op": "combine",
            "kind": "unite",
            "a": 32,
            "b": 48
        },
        {
            "op": "revolve",
            "inner": 1,
            "width": 4,
            "height": 4,
            "degrees": 90,
            "circle": true
        },
        {
            "op": "box",
            "root": true,
            "at": [
                3,
                5,
                1
            ],
            "size": [
                1,
                6,
                2
            ],
            "turn": 3,
            "jitter": 4
        },
        {
            "op": "combine",
            "kind": "subtract",
            "a": 6,
            "b": 9
        }
    ]
};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (curve end across a cylinder seam)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
    // Six steps with a revolve, replayed in every frame, take 77-101 s on a
    // hosted runner and passed 120 s in the merge queue.
}, 240_000);
