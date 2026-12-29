// Guard for fuzz hunt bucket 2f372b6604 (fifth cause), from the case
// fuzz hunt run of 29 December found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f372b6604 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addPolygonPrismShell","args":{"n":3,"radius":2,"height":1,"cx":0,"cy":0,"cz":0}},{"opName":"makeEdgeVertex","args":{"baseIdx":716,"pos":[0,1,0]}},{"opName":"makeEdgeVertex","args":{"baseIdx":1,"pos":[0,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":519,"bIdx":494}}]};

it("hunt bucket 2f372b6604: makeFaceEdge invariant-violation: outer edges cross (fifth cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "2f372b6604", CASE);
}, 120_000);
