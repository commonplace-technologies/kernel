// Guard for fuzz hunt bucket fb9ff3ce53: the case hunt run 33 hit on main,
// shrunk on that run's shards. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A torus united with a quarter of a revolved ring about the same axis, the
// ring's walls revolved in three 30° pieces. The circles the two share were
// solved on the middle piece only (its midpoint test read a point of the
// circle off the end pieces), so the end pieces were never cut, the exact
// engine refused, and the fallback closed in one frame and not another.
const CASE_COAXIAL_PIECES: unknown = {"steps":[{"op":"revolve","inner":1,"width":3,"height":3,"degrees":360,"circle":true},{"op":"revolve","inner":3,"width":1,"height":4,"degrees":90,"circle":false},{"op":"combine","kind":"unite","a":31,"b":42}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (coaxial revolves, wall in pieces)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_COAXIAL_PIECES);
}, 120_000);

// The same pair of revolves after other steps, the torus's bottom rim tangent
// to the ring's flat end across its 30° pieces. That rim, an edge of the
// torus, was clipped to each piece a band past its corners; with the weld at
// the operands' size the arcs missed their corners by 1e-5 when moved, and the
// exact engine refused in that frame only. It is now cut where it leaves the face.
const CASE_TANGENT_RIM: unknown = {"steps":[{"op":"box","root":true,"at":[0,5,1],"size":[2,1,5],"turn":1,"jitter":1},{"op":"box","root":false,"at":[0,0,1],"size":[1,1,5],"turn":1,"jitter":4},{"op":"cylinder","root":false,"at":[3,3,4],"radius":3,"height":4,"axis":1,"wedge":3,"jitter":2},{"op":"combine","kind":"unite","a":57,"b":12},{"op":"fold","size":[5,2,0],"crease":3,"degrees":-180},{"op":"offset","mode":"move","face":93,"steps":0,"reach":0},{"op":"push","face":47,"steps":2,"reach":2},{"op":"revolve","inner":2,"width":3,"height":3,"degrees":360,"circle":true},{"op":"revolve","inner":3,"width":1,"height":4,"degrees":90,"circle":false},{"op":"push","face":39,"steps":-2,"reach":3},{"op":"combine","kind":"intersect","a":45,"b":42},{"op":"combine","kind":"unite","a":31,"b":42}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (torus rim tangent to a revolve's end)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_TANGENT_RIM);
}, 120_000);
