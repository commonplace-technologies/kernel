/**
 * The test files that check what happens before a lazily loaded chunk
 * arrives. `arrangementFill.ts` does not load the arrangement for them
 * (it loads those chunks with it), and `vitest.config.ts` runs them in
 * the isolated project: in a shared worker an earlier file has already
 * loaded the chunk. Paths are relative to the kernel's `src/`.
 */
export const BEFORE_LOAD_TEST_FILES: readonly string[] = [
    'core/half-edge/CurvedEdgeOps.lazy.test.ts',
    'core/half-edge/HostPatchCore.test.ts',
    'core/half-edge/KernelQuery.curvedSides.test.ts',
    'core/half-edge/MeshGLConverter.frustumFacing.test.ts',
    'core/half-edge/RuledSurface.zeroArcRadius.test.ts',
    'core/half-edge/SurfaceIntersectionCore.test.ts',
    'core/half-edge/TrimmedRailCore.test.ts',
    'core/half-edge/WindowPaneHostPatch.test.ts',
    'core/math/CurveIntersection.preload.test.ts',
    'core/commands/MeshPostconditionGate.loading.test.ts',
];
