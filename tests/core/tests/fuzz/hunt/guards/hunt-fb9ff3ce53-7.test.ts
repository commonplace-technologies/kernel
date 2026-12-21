// Guard for fuzz hunt bucket fb9ff3ce53, the smallest case a seed-51 rerun
// of the hunt hit after its run-51 fixes. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box turned 1e-7 rad about z, united with a quarter cylinder whose axis
// lies along the box's side to within that turn and whose end stands 1e-3
// inside the box's end. The side's section of the wall is an ellipse 1.5e7
// across, and the line × ellipse crossing read the box's vertical edge,
// 1e-3 past the section's end, as that end: the span's slack is an angle,
// a millimeter along so long an ellipse. The cut ran on to the edge,
// leaving a sliver face whose ellipse reached its corner in place but not
// moved, and the moved result lost 3e-5 of its volume. A crossing read as
// an end must now lie at it.
const CASE_LONG_ELLIPSE_END: unknown = {"steps": [{"op": "box", "root": false, "at": [3, 1, 2], "size": [2, 2, 1], "turn": 3, "jitter": 0}, {"op": "cylinder", "root": false, "at": [3, 2, 1], "radius": 3, "height": 1, "axis": 1, "wedge": 2, "jitter": 4}, {"op": "combine", "kind": "unite", "a": 0, "b": 0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (crossing past a long ellipse's end)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_LONG_ELLIPSE_END);
}, 120_000);
