// Guard for fuzz hunt bucket 2f372b6604 (third cause), from the case
// fuzz hunt run 98 found on 2026-12-25 (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f372b6604 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addVertex","args":[-1,0,0]},{"opName":"makeEdgeVertex","args":{"baseIdx":0,"pos":[0,0,0]}},{"opName":"addPolygonPrismShell","args":{"n":8,"radius":2,"height":1,"cx":0,"cy":0,"cz":0}},{"opName":"makeEdgeVertex","args":{"baseIdx":382,"pos":[0,-1,0]}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":474}},{"opName":"makeFaceEdge","args":{"aIdx":477,"bIdx":0}}]};

it("hunt bucket 2f372b6604: makeFaceEdge invariant-violation: outer edges cross (third cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "2f372b6604", CASE);
}, 120_000);
