import { kernelPart, loadKernelParts } from './kernelPart';
// Every module that declares a lazily loaded part, so that the registry
// holds them all once this module has loaded (a part only a lazily
// loaded module declares is found by `loadKernelParts` as it loads).
import './half-edge/EditLane';
import './commands/CommandPassLane';
import './bsp/MeshBoolean';
import './half-edge/CurvedSurfaceBuildersCore';
import './half-edge/EntityTolerance';
import './half-edge/PinchedLoopsCore';
import './half-edge/CoincidentFacesCore';
import './half-edge/FacesMeetCore';
import './half-edge/RadialRingCore';

// The arrangement's face sync registers itself as it loads; nothing in
// the kernel reads it through a loader of its own.
kernelPart('arrangement-face-sync', () => import('./arrangement/ArrangementFaceSync'));

/**
 * Load every part of the kernel that loads lazily: the edit lane, the
 * exact Boolean and its solvers, the curved-face builders, the validator's
 * lazily loaded rules, the evaluators, the verbs' steps and the rest
 * (`kernelPart.ts` lists them as they declare themselves). The host
 * loads each when a tool first needs it, to keep its first paint small; a
 * host with no such budget awaits this once, before its first edit, and
 * from then on nothing it calls finds a part still loading. Loading twice
 * is harmless; a failed load rejects, and the next call retries it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export async function loadKernel(): Promise<void> {
    await loadKernelParts();
}
