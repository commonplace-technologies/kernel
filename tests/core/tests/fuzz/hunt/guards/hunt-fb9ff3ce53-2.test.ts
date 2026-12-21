// Guard for fuzz hunt bucket fb9ff3ce53: the cases run 21 still hit after the
// first fix (whose guard is hunt-fb9ff3ce53.test.ts), shrunk from that run's
// shards. Each must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cone frustum less a pushed box holding its base circle: moved, a cut ended a
// hair past the cone's seam and its piece ran back round the circle; the exact
// engine refused and the fallback's answer was 4% off.
const CASE_SEAM_WRAP: unknown = {"steps":[{"op":"cylinder","root":true,"at":[0,1,1],"radius":5,"height":5,"axis":1,"wedge":0,"jitter":0},{"op":"box","root":true,"at":[0,0,0],"size":[2,5,1],"turn":0,"jitter":1},{"op":"push","face":59,"steps":-3,"reach":0},{"op":"loft","size":[2,0,6],"top":[2,0,0],"turn":0,"circle":true},{"op":"combine","kind":"subtract","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (cut past a cone's seam)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_SEAM_WRAP);
}, 120_000);

// A box cut from a cylinder, less that cylinder: the box face's edge along a ruling
// of the wall was never imprinted on it, so in some frames the exact engine
// refused and the fallback kept a flat shell thinner than the weld.
const CASE_ALONG_RULING: unknown = {"steps":[{"op":"cylinder","root":false,"at":[1,2,3],"radius":2,"height":5,"axis":0,"wedge":0,"jitter":0},{"op":"box","root":false,"at":[0,0,6],"size":[5,2,2],"turn":1,"jitter":1},{"op":"combine","kind":"intersect","a":1,"b":0},{"op":"combine","kind":"subtract","a":1,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (seam along a wall's ruling)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_ALONG_RULING);
}, 120_000);

// A box united with a cylinder, its ends a millionth inside the cylinder's
// caps: the fallback's result, faceted in one frame, differs by its facets'
// chord loss (0.15%), which the frame check held to 1e-3.
const CASE_FACETED: unknown = {"steps":[{"op":"box","root":false,"at":[0,2,2],"size":[1,1,1],"turn":0,"jitter":3},{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[0,1,0],"radius":6,"height":1,"axis":1,"wedge":0,"jitter":0},{"op":"combine","kind":"unite","a":0,"b":19}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (faceted fallback)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_FACETED);
}, 120_000);
