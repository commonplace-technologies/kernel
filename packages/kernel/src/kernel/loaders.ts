// The per-capability loaders (docs/kernel/LOADING.md), on the lane-free
// `./core` entry (`packages/kernel/src/kernel/core.ts`) only. The package's main entry
// loads every part as it is imported, so it carries none of them (removed
// from it in 0.2.0).
export { EditLaneNotLoaded, editLaneLoaded, loadEditLane } from '../core/half-edge/EditLane';
export { loadMassProperties } from '../core/half-edge/MassPropertiesCore';
export { loadUnfolding } from '../core/analysis/UnfoldingCore';
export { loadReplayStep } from '../core/commands/MeshCommands';
export { loadRadialRing } from '../core/half-edge/RadialRingCore';
export { geometryClassLoaded, loadGeometryClass } from '../core/half-edge/KernelTessellation';
export {
    curveEvaluatorLoaded,
    curvedOffsetHeld,
    curvedOffsetLoaded,
    imprintLoaded,
    loadCurveEvaluator,
    loadCurvedOffset,
    loadImprint,
    loadSurfaceArea,
    loadSweepAlongPath,
    surfaceAreaLoaded,
    sweepAlongPathLoaded,
} from '../core/kernelLoaders';
