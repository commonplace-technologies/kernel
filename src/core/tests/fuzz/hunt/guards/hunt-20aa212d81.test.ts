// Guard for fuzz hunt bucket 20aa212d81 (#490), found by a local
// variant sweep around another revolve-push case. The second step's
// zero-degree revolve is refused and leaves its profile, a small sheet
// standing on the edge of the first revolve's start cap; the third step's
// rectangle covers that sheet with a side along the same edge. The
// Rectangle draw's separate-sheet path redrew the wrapped sheet's side as
// a wire, and it threw because that side already bounds the small sheet.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    steps: [
        { op: 'revolve', inner: 3, width: 2, height: 2, degrees: 90, circle: false, root: true, at: [-1, 3] },
        { op: 'revolve', inner: 1, width: 1, height: 1, degrees: 0, circle: false, root: true, at: [0, 3] },
        { op: 'revolve', inner: 1, width: 2, height: 2, degrees: 90, circle: false, root: true, at: [-1, 3] },
    ],
};

it('hunt bucket 20aa212d81: revolve threw: drawSheetFromTemplate', async () => {
    await expectCleanReplay('verbs/revolve-push', '20aa212d81', CASE);
}, 120_000);
