// Guard for fuzz hunt bucket d288001ffe, sixth cause (hunt run 24's seed,
// rerun on the fifth cause's fix, verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// A box, a quarter cylinder and a revolve subtracted, then a piece of the
// revolved wall pushed: the push shifts the piece, and the wall it sweeps
// out of each edge the cut left (a curve read off two surfaces) was made a
// plane, though the curve's plane does not hold the push's direction. The
// kernel's volume and the mesh disagreed by 0.5%.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const PUSHED_AFTER_CUT: unknown = {"steps": [{"op": "box", "root": false, "at": [0, 2, 0], "size": [4, 4, 1], "turn": 1, "jitter": 4}, {"op": "cylinder", "root": true, "at": [2, 0, 0], "radius": 3, "height": 5, "axis": 1, "wedge": 2, "jitter": 1}, {"op": "revolve", "inner": 0, "width": 3, "height": 2, "degrees": 180, "circle": true}, {"op": "combine", "kind": "subtract", "a": 51, "b": 1}, {"op": "push", "face": 505, "steps": 6, "reach": 0}]};

it("hunt bucket d288001ffe (sixth cause): the wall a push sweeps out of a cut's curve is ruled, not flat", async () => {
    await expectCleanReplay("verbs/frame", "d288001ffe", PUSHED_AFTER_CUT);
}, 120_000);
