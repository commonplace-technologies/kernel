// Guard for fuzz hunt bucket d288001ffe, the case hunt run 101's branch rerun hit (target verbs/revolve-push).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: d288001ffe -->
// A 1° revolve's top gets a block, the block's round end is pushed in (a rigid shift) and back out
// (grown concentric from the shifted center): the end lands 1.41e-6 past the round wall, and the top
// face's loop ran out past its outline and back, its triangles covering 9.1e-3 of a face of 5.8e-3.
// The push is now refused as not a valid solid (validator rule 8g reads the lobe), never drawn wrong.
import { expect, it } from 'vitest';
import { huntTarget } from '../targets';
import { bucketId, bucketKey } from '../signature';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 0, width: 2, height: 1, degrees: 1, circle: false, root: false, at: [0, 0] },
        { op: 'push', face: 113, steps: 1, reach: 1, near: false },
        { op: 'push', face: 319, steps: -1, reach: 0, near: false },
        { op: 'push', face: 116, steps: 1, reach: 0, near: false },
    ],
};

it('hunt bucket d288001ffe (run 101 revolve-push case): the pushed-back end is refused, not drawn wrong', async () => {
    const t = huntTarget('verbs/revolve-push');
    await t.setup?.();
    const failure = await t.run(CASE);
    expect(failure && bucketId(bucketKey(failure))).not.toBe('d288001ffe');
    expect(failure?.severity ?? 'refusal').toBe('refusal');
}, 240_000);
