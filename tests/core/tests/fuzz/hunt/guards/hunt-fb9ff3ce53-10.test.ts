// Guard for fuzz hunt bucket fb9ff3ce53, the smallest case run 66 hit on
// main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A half cylinder lying along x intersected with a tube swept up and back
// from its end: the tube's start disc stands on the half cylinder's bottom
// edge, and its wall is tangent to the half cylinder's wall at a corner of
// the half cylinder's end, jittered 1e-6 apart. There the end's arc lies
// on the tube's wall for 1e-3 before it leaves it: a seam of the half
// cylinder that the tube's wall had no edge for, so the exact engine
// refused in every frame (`imprint:point-touch`) and the fallback closed
// in place and swapped but not moved. A seam lying on a rail face from one
// of its corners to another is now imprinted there.
const CASE_TANGENT_CORNER: unknown = {"steps":[{"op":"cylinder","root":false,"at":[0,1,2],"radius":3,"height":1,"axis":1,"wedge":1,"jitter":3},{"op":"sweep","size":1,"path":[[-3,0,2]],"circle":true},{"op":"combine","kind":"intersect","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (tube tangent at a half cylinder's corner)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_TANGENT_CORNER);
}, 120_000);
