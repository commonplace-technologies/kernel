// Guard for fuzz hunt bucket fb9ff3ce53, the smallest case run 57 hit on
// main after the run-51 fixes. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a three-quarter cylinder lying on its side under it,
// the cylinder's top 3e-4 into the box's bottom and its end 1e-3 past the
// box's side. On that side the section of the wall is a circle of which
// only an arc 0.025 long, 0.4% of it, cuts across the face's corner. The
// clip found the circle's crossings of the face's edges by sampling, and
// both crossings of one edge fell between two samples at every
// resolution: the arc was never cut, the side never divided, and the
// union was refused in place and swapped but fell back and committed
// moved. A plane section's circle or ellipse now crosses the face's
// straight edges (and arcs) in closed form.
const CASE_CORNER_ARC: unknown = {"steps":[{"op":"box","root":false,"at":[0,0,3],"size":[1,1,1],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[0,0,1],"radius":4,"height":1,"axis":1,"wedge":3,"jitter":4},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (section arc across a face's corner)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_CORNER_ARC);
}, 120_000);
