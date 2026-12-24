// Guard for fuzz hunt bucket b0bbe82b7a (second cause), from the case the
// hunt found on 2026-12-24 after the first fix.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: b0bbe82b7a -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"makeDevelopableBezierFace","args":{"regime":"conic","originX":0,"originY":0,"originZ":0,"offsetY":0,"offsetZ":0,"apexX":0,"apexY":-1,"apexZ":0,"conicScale":0.3,"twist":0}},{"opName":"makeEdgeVertex","args":{"baseIdx":0,"pos":[0,0,1]}},{"opName":"addVertex","args":[0,0,0]},{"opName":"makeFaceEdge","args":{"aIdx":233,"bIdx":1}},{"opName":"addVertex","args":[0,0,0]},{"opName":"makeFaceEdge","args":{"aIdx":318,"bIdx":761}}]};

it("hunt bucket b0bbe82b7a: makeFaceEdge invariant-violation: rule 43 (second cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "b0bbe82b7a", CASE);
}, 120_000);
