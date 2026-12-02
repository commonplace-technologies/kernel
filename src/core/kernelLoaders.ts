/**
 * The kernel's per-capability loaders, on the public surface
 * (docs/kernel/LOADING.md).
 *
 * `loadKernel()` loads every lazily loaded part at once. A host with a
 * first-paint budget imports from the lane-free entry
 * (`@commonplace-technologies/kernel/core`) and loads each capability when
 * a tool first needs it, with these. Each loader loads once however many
 * callers it has; a failed load rejects and the next call retries it. Each
 * resolves to nothing: what a capability holds is read through the verbs and
 * queries that use it, never through the module it loads.
 *
 * Each is its own function, so importing one keeps only that loader and
 * what it imports. The edit lane, the radial ring and the surface
 * analysis load through their own modules' loaders (`loadEditLane`,
 * `loadRadialRing`, `loadGeometryClass`), which the entry exports as they
 * are.
 * @internal
 */
import { loadCommitImprint } from './half-edge/CommitImprintCore';
import { loadDevelopedArcEvaluator } from './half-edge/DevelopedArcCore';
import { loadFaceArea } from './half-edge/FaceAreaCore';
import { RAIL_SWEEP_HELD, loadRailSweep } from './scene/railSweepLoader';
import { loadPathSweep } from './verbs/pathSweep';

const done = (): undefined => undefined;

/**
 * Load the curve evaluator: the exact evaluation of developed arcs,
 * trimmed rails and the curves a patch carries. Until it loads, a verb or
 * query that has to evaluate such a curve refuses with
 * `evaluator-not-loaded`, and display draws the curve on its fallback.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadCurveEvaluator(): Promise<void> {
    return loadDevelopedArcEvaluator().then(done);
}

/**
 * Whether {@link loadCurveEvaluator} has loaded.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function curveEvaluatorLoaded(): boolean {
    return loadDevelopedArcEvaluator.loaded();
}

/**
 * Load the imprint (ADR-108): the step that cuts every face a committed
 * edit crosses, and the curve and face intersection solvers it reads. It
 * loads the curve evaluator too. A verb asked to imprint awaits it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadImprint(): Promise<void> {
    return loadCommitImprint().then(done);
}

/**
 * Whether {@link loadImprint} has loaded.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function imprintLoaded(): boolean {
    return loadCommitImprint.loaded();
}

/**
 * Load the true surface area of a face (integrated on its surface, not on
 * its facets). Until it loads, a face's area reads `null`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadSurfaceArea(): Promise<void> {
    return loadFaceArea().then(done);
}

/**
 * Whether {@link loadSurfaceArea} has loaded.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function surfaceAreaLoaded(): boolean {
    return loadFaceArea.loaded();
}

/**
 * Load the sweep of a profile along a path of edges (`sweep`). The verb
 * awaits it; it starts loading the imprint too, without waiting for it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadSweepAlongPath(): Promise<void> {
    return loadPathSweep();
}

/**
 * Whether {@link loadSweepAlongPath} has loaded.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function sweepAlongPathLoaded(): boolean {
    return loadPathSweep.loaded();
}

/**
 * Load what `offset` needs to push or drill a curved face: the sweep of a
 * trimmed rail and the drill through it, with the exact Boolean they
 * compose with. Rejects in a build that holds them
 * ({@link curvedOffsetHeld}); `offset` then refuses such a push with a
 * reason instead of waiting.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadCurvedOffset(): Promise<void> {
    return loadRailSweep().then(done);
}

/**
 * Whether {@link loadCurvedOffset} has loaded.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function curvedOffsetLoaded(): boolean {
    return loadRailSweep.loaded();
}

/**
 * Whether this build ships without what {@link loadCurvedOffset} loads (a
 * host build may hold it out). A build-time constant.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function curvedOffsetHeld(): boolean {
    return RAIL_SWEEP_HELD;
}
