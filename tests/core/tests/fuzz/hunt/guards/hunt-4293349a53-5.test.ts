// Guard for fuzz hunt bucket 4293349a53, the case hunt run 45 hit on main,
// shrunk on that run's shards. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box intersected with a revolved circle, the box's bottom 3e-4 above
// the ring's lowest circle. The bottom crosses the ring's wall at a grazing
// angle, and each patch's cut curve ended 3e-9 past the seam between the
// wall's patches, where the wall's own imprint put the vertex on its seam.
// With the box as the first operand the sew kept the box's point, off the
// wall's patch by more than validator rule 27 allows, and the
// intersection was refused in that order only. A seam vertex now takes
// whichever side's point lies nearer every face at it.
const CASE_GRAZING_SEAM_END: unknown = {"steps":[{"op":"box","root":false,"at":[0,0,1],"size":[4,6,5],"turn":1,"jitter":4},{"op":"revolve","inner":3,"width":2,"height":4,"degrees":270,"circle":true},{"op":"combine","kind":"intersect","a":61,"b":48}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (grazing cut ending past a patch seam)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_GRAZING_SEAM_END);
}, 120_000);
