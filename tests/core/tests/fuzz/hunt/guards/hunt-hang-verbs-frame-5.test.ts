// Guard for fuzz hunt bucket hang-verbs-frame, from hunt run 104 (seed 104).
// Issue: https://github.com/commonplace-technologies/kernel/issues/283
// The imprint of a Boolean in the case (a unite, or the carve of a push) follows a cut's loose end onto the next face,
// solving the two faces again through that one point. The branch traced there stayed on
// the point (every node within the tolerance of the seed), so its length was zero; its
// parameters, read per unit of length, were NaN, and the walk along it never reached its
// end. A branch no longer than the tolerance now has no run through the point.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        {"op": "cylinder", "root": true, "at": [2, 2, 4], "radius": 2, "height": 3, "axis": 1, "wedge": 0, "jitter": 4},
        {"op": "box", "root": false, "at": [3, 0, 5], "size": [1, 6, 1], "turn": 1, "jitter": 4},
        {"op": "push", "face": 451, "steps": -3, "reach": 2},
        {"op": "offset", "mode": "inset", "face": 68, "steps": -6, "reach": 1},
        {"op": "push", "face": 430, "steps": 3, "reach": 3},
        {"op": "combine", "kind": "unite", "a": 63, "b": 40},
        {"op": "box", "root": false, "at": [5, 0, 3], "size": [2, 5, 3], "turn": 3, "jitter": 1},
    ],
};

it('hunt bucket hang-verbs-frame (run-104 case): runs to the end', async () => {
    await expectCleanReplay('verbs/frame', 'hang-verbs-frame', CASE);
}, 300_000);
