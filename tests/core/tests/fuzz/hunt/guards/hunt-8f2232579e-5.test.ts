// Guard for fuzz hunt bucket 8f2232579e (fifth cause), from the case
// fuzz hunt run of 30 December found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8f2232579e -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addCuboidShell","args":{"minX":0,"minY":0,"minZ":0,"extX":0.5,"extY":0.8,"extZ":48}},{"opName":"moveVertex","args":{"vertexIdx":2,"pos":[-98,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":61,"bIdx":695}},{"opName":"makeFaceEdge","args":{"aIdx":1,"bIdx":3}}]};

it("hunt bucket 8f2232579e: makeFaceEdge invariant-violation: Complex (fifth cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "8f2232579e", CASE);
}, 120_000);
