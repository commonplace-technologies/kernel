// Guard for fuzz hunt bucket 8f2232579e (second cause), from the case
// fuzz hunt run 98 found on 2026-12-25 (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 8f2232579e -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addPolygonPrismShell","args":{"n":6,"radius":1,"height":1,"cx":0,"cy":0,"cz":0}},{"opName":"makeEdgeVertex","args":{"baseIdx":78,"pos":[0,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":116,"bIdx":587}},{"opName":"makeFaceEdge","args":{"aIdx":16,"bIdx":1}}]};

it("hunt bucket 8f2232579e: makeFaceEdge invariant-violation: Complex (second cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "8f2232579e", CASE);
}, 120_000);
