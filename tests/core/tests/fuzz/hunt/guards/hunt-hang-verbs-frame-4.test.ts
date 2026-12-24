// Guard for fuzz hunt bucket hang-verbs-frame: the case run 85 left running
// when its shard timed out (seed 1812695353, index 48). It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A loft from a circle up to a smaller one, a cylinder subtracted, then a
// face pushed 2.5e-6 off the loft's rim: the curve the push's plane cuts on
// the loft leaves the rim circle at about 1e-5 rad from both its ends, so
// within the tolerance of it for 7% of its length from each end. The
// stretch the curves share was searched for only beside a lone contact, so
// these two contacts read as thousands of tangent crossings that never
// settled: two minutes a pair, eleven minutes the push. The smaller first
// try beside each contact then ran to its budget, 20 s a pair, before the
// stretch was searched for; it now gives up once its crossings pile up
// inside the stretch: about a minute in all.
const CASE_TWO_CONTACT_STRETCHES: unknown = {"steps":[{"op":"box","root":true,"at":[2,6,1],"size":[4,2,3],"turn":0,"jitter":0},{"op":"cylinder","root":true,"at":[3,0,0],"radius":2,"height":5,"axis":1,"wedge":3,"jitter":2},{"op":"sweep","size":2,"path":[[-3,3,0],[-3,0,-1],[3,-2,3]],"circle":true},{"op":"loft","size":[3,2,4],"top":[0,-2,1],"turn":0,"circle":true},{"op":"combine","kind":"subtract","a":56,"b":19},{"op":"cylinder","root":true,"at":[0,6,0],"radius":3,"height":3,"axis":0,"wedge":0,"jitter":2},{"op":"combine","kind":"subtract","a":55,"b":4},{"op":"offset","mode":"wall","face":400,"steps":6,"reach":3},{"op":"push","face":366,"steps":-5,"reach":3}]};

it("hunt bucket hang-verbs-frame: verbs/frame hang (a curve sharing a stretch with a circle from both its ends)", async () => {
    await expectCleanReplay("verbs/frame", "hang-verbs-frame", CASE_TWO_CONTACT_STRETCHES);
    // Ten minutes, still under the eleven the hang took. On a hosted runner,
    // beside the other longest files of its shard, the replay takes from 2.5
    // to almost 7 minutes, past the five it had; making the case itself
    // faster is the real fix.
}, 600_000);
