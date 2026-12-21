// Guard for fuzz hunt bucket 4293349a53, the smallest case a seed-51 rerun
// of the hunt hit after its run-51 fixes. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A half cylinder's wall tangent to a box's side (turned 1e-7 rad) along
// the line where the wall meets the half cylinder's flat face: a line
// contact, which goes to the fallback engine. Swapped, the fallback put
// one corner of that line 5e-8 short of the wall's end, so the re-fit's
// Newton-Raphson solve onto the two flat faces there landed just off the
// wall's parameter domain and gave up; the wall was left faceted and the
// union refused in one operand order only. A solve that leaves the domain
// by less than the linear tolerance is now clamped onto its edge.
const CASE_CORNER_PAST_WALL_END: unknown = {"steps": [{"op": "cylinder", "root": false, "at": [6, 3, 2], "radius": 4, "height": 1, "axis": 1, "wedge": 1, "jitter": 0}, {"op": "box", "root": false, "at": [2, 0, 0], "size": [6, 1, 3], "turn": 3, "jitter": 0}, {"op": "combine", "kind": "unite", "a": 0, "b": 0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (line contact, corner past a wall's end)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_CORNER_PAST_WALL_END);
}, 120_000);
