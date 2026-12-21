// Seventh guard file for fuzz hunt bucket 2af00a2824 (the bucket came back after its fix).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2af00a2824 -->
// The case is the one the hunt's triage printed for the bucket on the seed-66 rerun of the run-66
// fix's branch; it failed on main too. A cylinder with a square hole through it is intersected with a
// second cylinder whose rim touches the hole's wall along one line, the caps coplanar, and the lens is
// united back. On each cap, the second cylinder's rim leaves the touch point along the hole's edge,
// both ways, bent off it by 3.5e-7. The vertex there lies on the solid's edge, so its wires were placed
// by the cap's plane but ordered by the fan's tangent plane, which turns the other way: the two arcs
// were swapped, the hole was threaded into the lens, and the imprint folded a cap piece back
// (`imprint:invalid`). The BSP fallback's union was 0.18% short. Wires a face's plane placed are now
// ordered in that plane.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [3, 1, 0], "size": [1, 2, 1], "turn": 0, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [5, 2, 0], "radius": 5, "height": 1, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "combine", "kind": "subtract", "a": 0, "b": 0 },
        { "op": "cylinder", "root": false, "at": [0, 2, 0], "radius": 6, "height": 1, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "combine", "kind": "intersect", "a": 1, "b": 0 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 }
    ]
};

it("hunt bucket 2af00a2824: combine volume: unite volume out of bounds (lens touching a hole's wall)", async () => {
    await expectCleanReplay("verbs/random", "2af00a2824", CASE);
}, 120_000);
