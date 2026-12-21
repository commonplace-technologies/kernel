// Guard for fuzz hunt bucket 984eb76450 (second cause, run 33's smallest case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 984eb76450 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    pattern: { kind: 'miura', nx: 2, ny: 4, shift: 0.6 },
    steps: [
        { op: 'fold', crease: 22, degrees: -110, followMarks: false, contact: 'stop', bend: false },
        { op: 'fold', crease: 1, degrees: -152, followMarks: false, contact: 'stop', bend: true },
        { op: 'fold', crease: 0, degrees: 0, followMarks: false, contact: 'stop', bend: false },
    ],
};

it('hunt bucket 984eb76450 (2): fold passed-through: miura <n>×<n> shift <n>', async () => {
    await expectCleanReplay('folds/patterns', '984eb76450', CASE);
}, 120_000);
