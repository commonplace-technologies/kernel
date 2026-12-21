// Guard for fuzz hunt bucket 2be7f48ffa, case 3: a local same-seed (57)
// hunt rerun's case: the same first stretch, the path then turning straight back (a wall in the start cap's plane, rule 43).
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [{ op: 'sweep', size: 2, path: [[0, 0, -1], [0, 1, 0], [0, -1, 0]], circle: false }],
};

it('hunt bucket 2be7f48ffa, case 3: sweep postcondition-refused: sweep/postcondition-refused', async () => {
    await expectCleanReplay('verbs/random', '2be7f48ffa', CASE);
}, 120_000);
