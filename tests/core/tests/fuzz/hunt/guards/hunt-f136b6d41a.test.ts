// Guard for fuzz hunt bucket f136b6d41a, from fuzz hunt run 98 (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: f136b6d41a -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addCuboidShell","args":{"minX":0,"minY":0,"minZ":0,"extX":1,"extY":1,"extZ":1}},{"opName":"splitEdge","args":{"edgeIdx":1,"pos":[0,0,0]}},{"opName":"moveVertex","args":{"vertexIdx":8,"pos":[0,-1,0]}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":386}}]};

it("hunt bucket f136b6d41a: makeFaceEdge apply-threw: reconcile in collectVertexRing@VertexRingWalk.ts", async () => {
    await expectCleanReplay("kernel/phase-2", "f136b6d41a", CASE);
}, 120_000);
