// Guard for fuzz hunt bucket 4293349a53, the smallest case hunt run 51 hit
// on main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box minus a cylinder along its bottom edge whose ends lie 1e-9 past the
// box's sides, then the notched box intersected with the cylinder. The
// exact sew kept the box's corners on the wall's ends, 1e-9 past the
// wall's rails, and lent them no tolerance: the gap was under the pair's
// linear resolution (1.2e-9) but over validator rule 21's band for the
// wall (8.7e-10, read at the wall's own scale). The subtract fell back to
// the other engine in one frame only, and the intersect that followed was
// empty one way and not the other. The gap is now measured against the
// smaller of the two.
const CASE_END_PAST_RAIL: unknown = {"steps":[{"op":"box","root":false,"at":[2,3,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[2,4,0],"radius":1,"height":1,"axis":1,"wedge":0,"jitter":2},{"op":"combine","kind":"subtract","a":0,"b":0},{"op":"combine","kind":"intersect","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (cylinder end 1e-9 past a box side)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_END_PAST_RAIL);
}, 120_000);
