// Guard for fuzz hunt bucket 6c970ea399, third cause (hunt run 70, verbs/frame).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 6c970ea399 -->
// A curved wall pulled out a millionth leaves a flat sliver face between its
// old rim and its new one, each rail sampled at its own face's abscissae: the
// sliver's boundary crossed itself and the flat ear-clip filled a circular
// segment, so the soup lost volume though the solid had not.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "cylinder", "root": false, "at": [-1, 0, 0], "radius": 3, "height": 2, "axis": 0, "wedge": 0, "jitter": 0 },
        { "op": "box", "root": false, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "combine", "kind": "intersect", "a": 0, "b": 0 },
        { "op": "push", "face": 1, "steps": 2, "reach": 0 },
        { "op": "push", "face": 0, "steps": 2, "reach": 3 }
    ]
};

it("hunt bucket 6c970ea399: push volume: pull lost volume", async () => {
    await expectCleanReplay("verbs/frame", "6c970ea399", CASE);
}, 120_000);
