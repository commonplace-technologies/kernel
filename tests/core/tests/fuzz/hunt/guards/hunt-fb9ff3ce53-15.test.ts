// Guard for fuzz hunt bucket fb9ff3ce53, a case rebuilt from run 81's seeds.
// It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder less a loft, intersected with a cone-like loft of two circles:
// a cut on the cone-like loft touches its bottom rim circle at a point. The
// two curves stay within the tolerance over a stretch about the square root
// of twice the tolerance times the circle's radius, here 11 tolerances,
// longer than the 8 the curve solver read as one touch. Its roots there came
// two, five, then one at a new place at each finer resolution, never
// settled, and the imprint refused the cut as running beside the edge.
// A moved copy rounded the roots to a count that settled. The curve solver
// now reads a run of roots, a pair included, as one touch wherever the
// curves part on both sides of it within that stretch, and two touches in
// one such stretch as the same at two resolutions.
const CASE: unknown = {"steps":[{"op":"cylinder","root":true,"at":[0,0,0],"radius":1,"height":3,"axis":1,"wedge":2,"jitter":0},{"op":"cylinder","root":true,"at":[5,0,6],"radius":4,"height":2,"axis":1,"wedge":1,"jitter":1},{"op":"loft","size":[4,6,1],"top":[-2,-1,1],"turn":0,"circle":true},{"op":"loft","size":[4,6,3],"top":[2,0,2],"turn":2,"circle":false},{"op":"combine","kind":"subtract","a":48,"b":10},{"op":"combine","kind":"intersect","a":13,"b":0}]};

it("hunt bucket fb9ff3ce53 (-15): combine frame: combine/frame:motion (cut touching a loft's rim)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE);
}, 120_000);
