// Guard for fuzz hunt bucket 2f372b6604 (second cause), from the case a
// local hunt (seed 92, kernel/phase-2) found on 2026-12-24.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 2f372b6604 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addPolygonPrismShell","args":{"n":8,"radius":1,"height":1,"cx":0,"cy":0,"cz":0}},{"opName":"makeEdgeVertex","args":{"baseIdx":1,"pos":[0,0,0]}},{"opName":"addVertex","args":[0,0,0]},{"opName":"splitEdge","args":{"edgeIdx":624,"pos":[-2,0,0]}},{"opName":"addCuboidShell","args":{"minX":0,"minY":0,"minZ":1,"extX":2,"extY":0.7,"extZ":1}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":70}}]};

it("hunt bucket 2f372b6604: makeFaceEdge invariant-violation: outer edges cross (second cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "2f372b6604", CASE);
}, 120_000);
