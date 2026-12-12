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
