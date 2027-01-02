// Guard for fuzz hunt bucket 5692d1768c.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 5692d1768c -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "sequence": [
        { "opName": "addVertex", "args": [0, 0, 1] },
        { "opName": "makeEdgeVertex", "args": { "baseIdx": 0, "pos": [0, 0, 0] } },
        { "opName": "makeEdgeVertex", "args": { "baseIdx": 0, "pos": [1, 0, 0] } },
        { "opName": "makeFaceEdge", "args": { "aIdx": 1, "bIdx": 170 } },
        { "opName": "extrudeFace", "args": { "faceIdx": 0, "distance": 1 } },
        { "opName": "extrudeFace", "args": { "faceIdx": 0, "distance": -1 } },
        { "opName": "filletSolidEdge", "args": { "edgeIdx": 11, "radiusFrac": 0.9 } }
    ]
};

it("hunt bucket 5692d1768c: filletSolidEdge invariant-violation: Faces <id> and <id>", async () => {
    await expectCleanReplay("kernel/L1+L2", "5692d1768c", CASE);
}, 120_000);
