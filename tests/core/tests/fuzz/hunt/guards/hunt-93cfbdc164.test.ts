// Guard for fuzz hunt bucket 93cfbdc164, from fuzz hunt run 98 (kernel/L1).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 93cfbdc164 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addVertex","args":[-1,0,0]},{"opName":"makeEdgeVertex","args":{"baseIdx":0,"pos":[1,0,0]}},{"opName":"splitEdge","args":{"edgeIdx":0,"pos":[0,0,2]}},{"opName":"makeEdgeVertex","args":{"baseIdx":554,"pos":[0,0,1]}},{"opName":"moveVertex","args":{"vertexIdx":171,"pos":[0,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":1}}]};

it("hunt bucket 93cfbdc164: makeFaceEdge apply-threw: verticesNearDraw in adoptSketchPlane@ClusterAdoption.ts", async () => {
    await expectCleanReplay("kernel/L1", "93cfbdc164", CASE);
}, 120_000);
