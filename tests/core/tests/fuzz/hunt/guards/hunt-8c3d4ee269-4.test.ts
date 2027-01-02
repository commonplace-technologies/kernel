// Guard for fuzz hunt bucket 8c3d4ee269, its fourth case.
// Issue: https://github.com/commonplace-technologies/kernel/issues/1912
// An arc whose middle lies on a bent face it otherwise leaves was taken for
// a line on the face and split it.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps": [{"op": "lines", "points": [[0, 3, 0], [3, 3, 0], [5, 0, 0], [3, 5, 0], [0, 3, 0], [0, 0, 0], [0, 0, 0]]}, {"op": "arc", "start": [1, 3, 0], "through": [2, 4, 1], "end": [3, 5, 0]}, {"op": "arc", "start": [1, 3, 0], "through": [2, 4, 1], "end": [3, 3, 0]}]};

it("hunt bucket 8c3d4ee269 (fourth case): an arc that leaves a bent face but for its middle does not split it", async () => {
    await expectCleanReplay("draw/sheets", "8c3d4ee269", CASE);
}, 120_000);
