// Guard for fuzz hunt bucket b0bbe82b7a (third cause), from the case
// fuzz hunt run of 30 December found (kernel/L1).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: b0bbe82b7a -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addVertex","args":[1,0,-1e-16]},{"opName":"makeEdgeVertex","args":{"baseIdx":0,"pos":[0,0,1]}},{"opName":"makeEdgeVertex","args":{"baseIdx":0,"pos":[-1,0,0]}},{"opName":"makeEdgeVertex","args":{"baseIdx":1,"pos":[0,1,0]}},{"opName":"addVertex","args":[0,0,0]},{"opName":"makeFaceEdge","args":{"aIdx":8,"bIdx":7}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":484}},{"opName":"makeFaceEdge","args":{"aIdx":1,"bIdx":1024}}]};

it("hunt bucket b0bbe82b7a: makeFaceEdge invariant-violation: rule 43 (third cause)", async () => {
    await expectCleanReplay("kernel/L1", "b0bbe82b7a", CASE);
}, 120_000);
