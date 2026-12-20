// Guard for fuzz hunt bucket 02ea598b43, its second case: found by a
// seed-45 hunt rerun on the fix's branch (target `verbs/revolve-push`).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 02ea598b43 -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 1, width: 5, height: 6, degrees: 360, circle: true },
        { op: 'cylinder', root: false, at: [1, 0, 4], radius: 4, height: 1, axis: 1, wedge: 2, jitter: 3 },
        { op: 'combine', kind: 'subtract', a: 40, b: 13 },
        { op: 'combine', kind: 'unite', a: 0, b: 40 },
    ],
};

it('hunt bucket 02ea598b43 (second case): combine suspect-refusal: combine/numerical-failure', async () => {
    await expectCleanReplay('verbs/revolve-push', '02ea598b43', CASE);
}, 120_000);
