/**
 * The kernel in a bare host: Node, nothing preloaded (no vitest setup
 * files), only the package entry and `await loadKernel()`. Prints, as
 * JSON, which lazily loaded parts were unloaded before and after, and
 * what the synchronous readers of a sample of them return after.
 *
 *   npx tsx --tsconfig config/tsconfig.app.json scripts/kernel-bare-host.ts
 *
 * `packages/kernel/src/core/kernelLoad.bareHost.test.ts` runs it.
 */
import { loadKernel } from '../packages/kernel/src/kernel/index';
import { kernelPartNames, unloadedKernelParts } from '../packages/kernel/src/core/kernelPart';
import { developedArcImplOrNull } from '../packages/kernel/src/core/half-edge/DevelopedArcCore';
import { commitImprintImplOrNull } from '../packages/kernel/src/core/half-edge/CommitImprintCore';
import { curveIntersectionSolverOrNull } from '../packages/kernel/src/core/math/CurveIntersection';
import { faceIntersectionSolverOrNull } from '../packages/kernel/src/core/math/FaceIntersection';
import { offsetCircleOrNull } from '../packages/kernel/src/core/half-edge/OffsetCircleCore';
import { unfoldingOrNull } from '../packages/kernel/src/core/analysis/UnfoldingCore';
import { arcCurvedHostOrNull } from '../packages/kernel/src/core/controller/arcCurvedHostLoader';
import { railSweepOrNull } from '../packages/kernel/src/core/scene/railSweepLoader';
import { geometryClassLoaded } from '../packages/kernel/src/core/half-edge/KernelTessellation';
import { revolutionReconcileOrNull } from '../packages/kernel/src/core/half-edge/RevolutionRecord';
import { sweepReconcileOrNull } from '../packages/kernel/src/core/half-edge/SweepRecord';
import { liveComposerOrNull, kernelComposerOrNull } from '../packages/kernel/src/core/half-edge/LiveComposer';
import { editLaneOpsLoaded } from '../packages/kernel/src/core/half-edge/EditLane';
import { coincidentFacesImplOrNull } from '../packages/kernel/src/core/half-edge/CoincidentFacesCore';
import { pinchedLoopsImplOrNull } from '../packages/kernel/src/core/half-edge/PinchedLoopsCore';

const before = unloadedKernelParts();
await loadKernel();
const readers = {
    editLane: editLaneOpsLoaded(),
    developedArc: developedArcImplOrNull() !== null,
    commitImprint: commitImprintImplOrNull() !== null,
    curveIntersectionSolver: curveIntersectionSolverOrNull() !== null,
    faceIntersectionSolver: faceIntersectionSolverOrNull() !== null,
    offsetCircle: offsetCircleOrNull() !== null,
    unfolding: unfoldingOrNull() !== null,
    arcCurvedHost: arcCurvedHostOrNull() !== null,
    railSweep: railSweepOrNull() !== null,
    geometryClass: geometryClassLoaded(),
    revolutionReconcile: revolutionReconcileOrNull() !== null,
    sweepReconcile: sweepReconcileOrNull() !== null,
    coincidentFaces: coincidentFacesImplOrNull() !== null,
    pinchedLoops: pinchedLoopsImplOrNull() !== null,
};
// The package has no WASM composer (only a host registers one); a push composes with the kernel's Boolean.
console.log(JSON.stringify({
    before, names: kernelPartNames(), after: unloadedKernelParts(), readers,
    composer: liveComposerOrNull() !== null, kernelComposer: kernelComposerOrNull() !== null,
}));
process.exit(0);
