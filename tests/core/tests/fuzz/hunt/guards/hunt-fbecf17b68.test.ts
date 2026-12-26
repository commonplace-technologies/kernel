// Guard for fuzz hunt bucket fbecf17b68, from the fuzz hunt run of 26 December (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: fbecf17b68 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"makeDevelopableBezierFace","args":{"regime":"conic","originX":0,"originY":0,"originZ":0,"offsetY":0,"offsetZ":0,"apexX":1,"apexY":0,"apexZ":0,"conicScale":-1,"twist":0}},{"opName":"addVoidShell","args":{"minX":0,"minY":0,"minZ":1,"extX":1,"extY":1,"extZ":1}},{"opName":"makeFaceEdge","args":{"aIdx":10,"bIdx":543}},{"opName":"makeFaceEdge","args":{"aIdx":1,"bIdx":10}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":3}}]};

it("hunt bucket fbecf17b68: makeFaceEdge invariant-violation: half-edge in loop has face=null", async () => {
    await expectCleanReplay("kernel/phase-2", "fbecf17b68", CASE);
}, 120_000);
