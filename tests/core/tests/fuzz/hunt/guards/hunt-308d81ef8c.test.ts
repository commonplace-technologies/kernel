// Guard for fuzz hunt bucket 308d81ef8c, from fuzz hunt run 98 (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 308d81ef8c -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addPolygonPrismShell","args":{"n":8,"radius":2,"height":1,"cx":0,"cy":0,"cz":0}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":874}},{"opName":"moveVertex","args":{"vertexIdx":0,"pos":[-1.9,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":1013,"bIdx":722}}]};

it("hunt bucket 308d81ef8c: makeFaceEdge apply-threw: edgeCrossingSegment in edgeCrossingSegment@ArrangementFaceSync.ts", async () => {
    await expectCleanReplay("kernel/phase-2", "308d81ef8c", CASE);
}, 120_000);
