// Guard for fuzz hunt bucket eadf787efa (second cause), from the case
// fuzz hunt run of 26 December found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: eadf787efa -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addVoidShell","args":{"minX":0,"minY":0,"minZ":0,"extX":1,"extY":1,"extZ":1}},{"opName":"filletSolidEdge","args":{"edgeIdx":765,"radiusFrac":0.1}},{"opName":"moveVertex","args":{"vertexIdx":288,"pos":[-10,0,0]}},{"opName":"makeFaceEdge","args":{"aIdx":178,"bIdx":0}}]};

it("hunt bucket eadf787efa: makeFaceEdge invariant-violation: inner loop vertex outside outer loop (second cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "eadf787efa", CASE);
}, 120_000);
