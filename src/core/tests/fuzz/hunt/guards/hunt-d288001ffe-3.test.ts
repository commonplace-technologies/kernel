// Guard for fuzz hunt bucket d288001ffe, fourth cause (hunt run 24, verbs/frame,
// shard 4, round 1, case 59, rebuilt from the run's seed).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// A box joined to a quarter cylinder through a hole in its wall, its face
// along the hole pushed past the cylinder's rim: the push slid the hole off
// the wall (the kernel's volume wrong), or stood a new wall back to back on
// the cylinder's wall (the surface ran over itself).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// The run's case: the box's top pulled up past the cylinder's top rim (the
// new wall lay on the cylinder's wall from the hole to the rim). Now joined exactly.
const PULLED_PAST_RIM: unknown = {"steps": [{"op": "cylinder", "root": false, "at": [3, 0, 1], "radius": 4, "height": 2, "axis": 0, "wedge": 1, "jitter": 0}, {"op": "box", "root": true, "at": [4, 1, 1], "size": [2, 1, 1], "turn": 0, "jitter": 4}, {"op": "imprint", "a": 223, "b": 54}, {"op": "push", "face": 461, "steps": 3, "reach": 0}, {"op": "combine", "kind": "unite", "a": 35, "b": 52}, {"op": "fold", "size": [4, 3, 0], "crease": 1, "degrees": -90}, {"op": "offset", "mode": "move", "face": 318, "steps": 2, "reach": 3}, {"op": "push", "face": 49, "steps": 6, "reach": 0}]};

it("hunt bucket d288001ffe (fourth cause): a face along a curved wall's hole pulled past the wall's rim", async () => {
    await expectCleanReplay("verbs/frame", "d288001ffe", PULLED_PAST_RIM);
}, 120_000);

// Shrunk: the box's bottom pulled down past the cylinder's bottom rim, 3e-4
// below the hole. The hole no longer slides off the wall; the new wall
// shares a 3e-4 strip with the cylinder's, which the exact join declines
// (a typed refusal) at once instead of cutting 1,170 tangent rulings.
const SHRUNK: unknown = {"steps": [{"op": "cylinder", "root": false, "at": [0, 0, 1], "radius": 3, "height": 2, "axis": 0, "wedge": 1, "jitter": 0}, {"op": "box", "root": false, "at": [0, 1, 1], "size": [2, 1, 1], "turn": 0, "jitter": 4}, {"op": "combine", "kind": "unite", "a": 0, "b": 0}, {"op": "fold", "size": [1, 1, 0], "crease": 0, "degrees": 0}, {"op": "push", "face": 49, "steps": 1, "reach": 0}]};

it("hunt bucket d288001ffe (fourth cause): the hole stays on its wall, the thin strip is refused at once", async () => {
    await expectCleanReplay("verbs/revolve-push", "d288001ffe", SHRUNK);
}, 120_000);
