// Guard for fuzz hunt bucket f6b1b87bc7, from fuzz hunt run 98 (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: f6b1b87bc7 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addPolygonPrismShell","args":{"n":8,"radius":1,"height":1,"cx":0,"cy":0,"cz":0}},{"opName":"moveVertex","args":{"vertexIdx":1,"pos":[0,-3,0]}},{"opName":"makeFaceEdge","args":{"aIdx":1,"bIdx":5}}]};

it("hunt bucket f6b1b87bc7: makeFaceEdge apply-threw: splitEdgesByCutter in splitEdgesByCutter@MeshEdgeSplit.ts", async () => {
    await expectCleanReplay("kernel/phase-2", "f6b1b87bc7", CASE);
}, 120_000);
