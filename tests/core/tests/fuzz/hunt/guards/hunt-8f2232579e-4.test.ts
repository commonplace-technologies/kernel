// Guard for fuzz hunt bucket 8f2232579e (fourth cause), from the case the
// fuzz hunt run of 28 December found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8f2232579e -->
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addCuboidShell","args":{"minX":0,"minY":0,"minZ":0,"extX":1,"extY":1,"extZ":1}},{"opName":"makeEdgeVertex","args":{"baseIdx":0,"pos":[-1,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":671,"bIdx":475}},{"opName":"moveVertex","args":{"vertexIdx":758,"pos":[-0.3,0,0]}},{"opName":"splitEdge","args":{"edgeIdx":100,"pos":[0,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":1,"bIdx":553}}]};

it("hunt bucket 8f2232579e: makeFaceEdge invariant-violation: Complex (fourth cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "8f2232579e", CASE);
}, 120_000);
