// Guard for fuzz hunt bucket 4293349a53: the cases run 21 still hit after the
// first fix (whose guard is hunt-4293349a53.test.ts), shrunk from that run's
// shards. Each must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box touching a cylinder's wall, intersected: in one order the exact engine
// sewed two coincident faces into a valid shell of no volume, in the other it
// found nothing.
const CASE_TOUCH: unknown = {"steps":[{"op":"cylinder","root":false,"at":[1,0,0],"radius":2,"height":3,"axis":1,"wedge":0,"jitter":3},{"op":"box","root":false,"at":[0,1,0],"size":[2,1,1],"turn":0,"jitter":0},{"op":"combine","kind":"intersect","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (box touching a cylinder)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_TOUCH);
}, 120_000);

// Swapped, the fallback's result is faceted and differs by its facets' chord
// loss, which the frame check held to 1e-3.
const CASE_FACETED: unknown = {"steps":[{"op":"cylinder","root":false,"at":[5,1,1],"radius":4,"height":2,"axis":2,"wedge":0,"jitter":0},{"op":"cylinder","root":false,"at":[3,1,0],"radius":3,"height":3,"axis":0,"wedge":2,"jitter":2},{"op":"combine","kind":"intersect","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (faceted fallback)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_FACETED);
}, 120_000);
