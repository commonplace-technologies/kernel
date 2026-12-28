// Guard for fuzz hunt bucket hang-verbs-random, from hunt run 104 (seed 104).
// Issue: https://github.com/commonplace-technologies/kernel/issues/134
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
        {"op": "box", "root": false, "at": [3, 6, 3], "size": [4, 5, 2], "turn": 2, "jitter": 1},
        {"op": "cylinder", "root": true, "at": [2, 5, 0], "radius": 2, "height": 2, "axis": 2, "wedge": 0, "jitter": 0},
        {"op": "push", "face": 111, "steps": 2, "reach": 1},
        {"op": "undo"},
        {"op": "undo"},
        {"op": "sweep", "size": 3, "path": [[-3, -2, 2], [1, 1, -3]], "circle": true},
        {"op": "cylinder", "root": false, "at": [3, 1, 5], "radius": 6, "height": 1, "axis": 1, "wedge": 0, "jitter": 4},
        {"op": "cylinder", "root": true, "at": [2, 2, 5], "radius": 5, "height": 5, "axis": 2, "wedge": 0, "jitter": 3},
        {"op": "offset", "mode": "inset", "face": 411, "steps": 5, "reach": 3},
        {"op": "push", "face": 323, "steps": -4, "reach": 1},
        {"op": "push", "face": 269, "steps": 1, "reach": 0},
    ],
};

it('hunt bucket hang-verbs-random (run-104 case): runs to the end', async () => {
    await expectCleanReplay('verbs/random', 'hang-verbs-random', CASE);
}, 300_000);
