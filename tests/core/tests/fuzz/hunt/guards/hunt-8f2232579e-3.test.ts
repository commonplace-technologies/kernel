// Guard for fuzz hunt bucket 8f2232579e (third cause), from the case
// fuzz hunt run of 26 December found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8f2232579e -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addVoidShell","args":{"minX":0.002,"minY":0,"minZ":0,"extX":1,"extY":1,"extZ":0.7}},{"opName":"moveVertex","args":{"vertexIdx":1003,"pos":[0,0,38]}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":407}}]};

it("hunt bucket 8f2232579e: makeFaceEdge invariant-violation: Complex (third cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "8f2232579e", CASE);
}, 120_000);
