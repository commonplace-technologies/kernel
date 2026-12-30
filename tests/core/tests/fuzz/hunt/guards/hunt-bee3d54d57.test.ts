// Guard for fuzz hunt bucket bee3d54d57, from the case a local fuzz hunt
// at the seed of the run of 30 December found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: bee3d54d57 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"sequence":[{"opName":"addPolygonPrismShell","args":{"n":3,"radius":5,"height":1,"cx":0,"cy":1,"cz":0}},{"opName":"makeDevelopableBezierFace","args":{"regime":"nearTwisted","originX":0,"originY":0,"originZ":0,"offsetY":0,"offsetZ":1,"apexX":0,"apexY":0,"apexZ":0,"conicScale":0,"twist":0}},{"opName":"makeFaceEdge","args":{"aIdx":536,"bIdx":0}},{"opName":"makeFaceEdge","args":{"aIdx":0,"bIdx":617}}]};

it("hunt bucket bee3d54d57: makeFaceEdge invariant-violation: zero-dihedral fold", async () => {
    await expectCleanReplay("kernel/phase-2", "bee3d54d57", CASE);
}, 120_000);
