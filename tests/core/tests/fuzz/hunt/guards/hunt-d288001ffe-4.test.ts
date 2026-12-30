// Guard for fuzz hunt bucket d288001ffe, fifth cause (hunt run 24's seed,
// rerun, verbs/revolve-push).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// Two revolved solids pushed twice: the push cut a tunnel through the big
// ring's wall, and its walls' far rails are edges of the hole in that wall.
// The wall split those edges where its own columns cross them, so each
// tunnel wall had more points on one rail than columns; the mesh export
// gave up on the strip and laid it flat over its boundary, a fan across the
// curved direction (the kernel's volume was right, the mesh's 0.2% off).
// The second push grows a face with a hole in it: the hole is kept since, a join of twice the faces.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const TWO_RINGS_PUSHED: unknown = {"steps": [{"op": "revolve", "inner": 2, "width": 1, "height": 3, "degrees": 270, "circle": true, "root": true, "at": [0, 5]}, {"op": "revolve", "inner": 3, "width": 1, "height": 5, "degrees": 360, "circle": false, "root": true, "at": [0, 2]}, {"op": "push", "face": 344, "steps": 5, "reach": 1, "near": true}, {"op": "push", "face": 185, "steps": 6, "reach": 1, "near": true}, {"op": "offset", "mode": "move", "face": 89, "steps": 6, "reach": 0, "near": true}]};

it("hunt bucket d288001ffe (fifth cause): a tunnel wall whose rail the holed wall split stays curved in the mesh", async () => {
    await expectCleanReplay("verbs/revolve-push", "d288001ffe", TWO_RINGS_PUSHED);
}, 240_000);
