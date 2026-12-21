// Guard for fuzz hunt bucket 4293349a53, the case hunt run 39 hit on main,
// shrunk on that run's shards. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a cylinder whose wall it grazes at a corner, its top
// 3e-7 above the cylinder's. With the cylinder as the edited solid, the
// box's top piece outside the wall is kept as a fan from the box's corner
// to the wall's arc. The validator measured the arc's chords against that
// fan by a projection held at the fan's border (the chords lie just outside
// it), which stalled 2.4 times the chord's sagitta from the arc, past the
// band, and the union was refused in that order only.
const CASE_FAN_OUTSIDE_WALL: unknown = {"steps":[{"op":"cylinder","root":true,"at":[0,2,0],"radius":6,"height":1,"axis":0,"wedge":0,"jitter":0},{"op":"box","root":false,"at":[0,-1,0],"size":[1,1,1],"turn":0,"jitter":3},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (fan outside a wall, chords measured at its border)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_FAN_OUTSIDE_WALL);
}, 120_000);
