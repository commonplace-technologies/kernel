// Guard for fuzz hunt bucket d51db0e2ea, eighth cause (run 70, verbs/frame).
// A cone frustum is intersected with a solid holding a cylinder whose
// lowest line lies 3e-7 above the frustum's base plane. The exact engine
// refuses it and the BSP result is re-fitted: a sliver 7e-3 thick between
// the two nearly tangent walls, its edges chords up to 1.2e-3 off them.
// The faces either side of each chord read it as different curves (a flat
// face the chord itself, a curved face the curve on its own surface under
// it), so the shell's measure left out the strips between: the kernel's
// volume was 4.5% under the solid's and 3% under the drawn surface's. Both
// faces now read a chord as the curve both their surfaces hold
// (`SharedRimPoint.ts`), in the measure and in the viewport.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"cylinder","root":true,"at":[2,2,1],"radius":6,"height":2,"axis":0,"wedge":1,"jitter":4},{"op":"box","root":false,"at":[1,2,4],"size":[6,1,1],"turn":1,"jitter":2},{"op":"cylinder","root":false,"at":[1,5,4],"radius":1,"height":3,"axis":2,"wedge":2,"jitter":4},{"op":"cylinder","root":true,"at":[6,2,2],"radius":4,"height":1,"axis":2,"wedge":0,"jitter":3},{"op":"push","face":72,"steps":5,"reach":0},{"op":"loft","size":[2,6,6],"top":[-2,2,2],"turn":1,"circle":false},{"op":"loft","size":[6,5,1],"top":[-2,1,2],"turn":3,"circle":true},{"op":"combine","kind":"intersect","a":39,"b":47}]};

it("hunt bucket d51db0e2ea (eighth cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/frame", "d51db0e2ea", CASE);
}, 120_000);
