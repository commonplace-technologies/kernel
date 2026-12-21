// Guard for fuzz hunt bucket 6c970ea399, fifth cause (hunt run 81, verbs/frame).
// A 3e-6 pull of a curved wall left flat slivers between its old and new rims; read later as
// `planar`, a sliver was ear-clipped across its crossing rims into a flap of the circular
// segment, and the soup (not the solid) read a later pull as losing volume.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 6c970ea399 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "cylinder",
            "root": false,
            "at": [
                0,
                0,
                0
            ],
            "radius": 5,
            "height": 2,
            "axis": 0,
            "wedge": 3,
            "jitter": 0
        },
        {
            "op": "push",
            "face": 326,
            "steps": 6,
            "reach": 3
        },
        {
            "op": "push",
            "face": 1,
            "steps": -1,
            "reach": 1
        },
        {
            "op": "push",
            "face": 300,
            "steps": 1,
            "reach": 0
        }
    ]
};

it("hunt bucket 6c970ea399: push volume: pull lost volume (run 81 case)", async () => {
    await expectCleanReplay("verbs/frame", "6c970ea399", CASE);
}, 120_000);
