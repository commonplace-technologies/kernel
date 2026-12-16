// Guard for fuzz hunt bucket d51db0e2ea, seventh cause (a variant of the
// run-57 case). A 270-degree cylinder is united with a circle loft whose
// base touches the cylinder's axis edge. The two operands read the touch
// point a little apart, the coplanar merge folds the needle between the two
// readings into the wall facet beside it, and that facet's outline came out
// touching itself: a corner on the facet's own edge. Its triangulation then
// filled a wedge beside the point, so the kernel's volume and the drawn
// surface's differed by 0.35%. The facet is now cut into the two regions
// either side of the touch (`TouchingLoopSplit.ts`).
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"cylinder","root":false,"at":[1,3,0],"radius":2,"height":3,"axis":1,"wedge":3,"jitter":3},{"op":"loft","size":[4,0,1],"top":[2,2,2],"turn":0,"circle":true},{"op":"combine","kind":"unite","a":0,"b":1}]};

it("hunt bucket d51db0e2ea (seventh cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/frame", "d51db0e2ea", CASE);
}, 120_000);
