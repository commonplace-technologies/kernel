// Guard for fuzz hunt bucket hang-verbs-revolve-push, from hunt run 104 (seed 104).
// Issue: https://github.com/commonplace-technologies/kernel/issues/454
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
        {"op": "revolve", "inner": 2, "width": 5, "height": 3, "degrees": 360, "circle": false, "root": true, "at": [3, 4]},
        {"op": "revolve", "inner": 1, "width": 4, "height": 6, "degrees": 180, "circle": false, "root": true, "at": [3, 0]},
        {"op": "box", "root": false, "at": [4, 0, 3], "size": [4, 5, 4], "turn": 3, "jitter": 1},
        {"op": "offset", "mode": "inset", "face": 510, "steps": -6, "reach": 1, "near": true},
        {"op": "push", "face": 5, "steps": -2, "reach": 3},
        {"op": "undo"},
        {"op": "push", "face": 143, "steps": -1, "reach": 2},
    ],
};

it('hunt bucket hang-verbs-revolve-push (run-104 case): runs to the end', async () => {
    await expectCleanReplay('verbs/revolve-push', 'hang-verbs-revolve-push', CASE);
}, 300_000);
