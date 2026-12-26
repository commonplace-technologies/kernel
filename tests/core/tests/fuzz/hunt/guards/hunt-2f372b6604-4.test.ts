// Guard for fuzz hunt bucket 2f372b6604 (fourth cause), from the case
// fuzz hunt run of 26 December found (kernel/L1).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f372b6604 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addVertex","args":[0,0.0001,0]},{"opName":"addVertex","args":[31,0,0.001]},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":1}},{"opName":"addVertex","args":[0,0,0]},{"opName":"splitEdge","args":{"edgeIdx":0,"pos":[0,0,1]}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":1}},{"opName":"makeEdgeVertex","args":{"baseIdx":1,"pos":[-0.4,0,0]}},{"opName":"splitEdge","args":{"edgeIdx":2,"pos":[-1,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":807,"bIdx":10}}]};

it("hunt bucket 2f372b6604: makeFaceEdge invariant-violation: outer edges cross (fourth cause)", async () => {
    await expectCleanReplay("kernel/L1", "2f372b6604", CASE);
}, 120_000);
