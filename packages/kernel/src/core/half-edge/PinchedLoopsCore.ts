/**
 * The eager seam of validator rule 32 (`PinchedLoops.ts`, off the
 * first-paint path).
 *
 * The rule and `detectFace`'s guard read a loop that passes through a
 * vertex twice. The reading lives in its own chunk, which starts loading
 * when this module evaluates, so it is in place long before the first
 * stroke closes a loop. Until it has loaded the rule reports nothing and
 * the guard lets a loop through, as before the rule existed. Under vitest
 * a setup file loads it for every test (`tests/test-setup/pinchedLoops.ts`).
 *
 * @module
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPart } from '../kernelPart';

/**
 * What `PinchedLoops.ts` provides.
 * @internal
 */
export interface PinchedLoopsImpl {
    /** Rule 32's messages, one per pinched loop. */
    checkPinchedLoops(mesh: HalfEdgeMesh): string[];
    /** Why a new face on `path` would be pinched, or `null`. */
    candidateLoopPinch(path: readonly HalfEdge[]): string | null;
}

let registered: PinchedLoopsImpl | null = null;

/**
 * Called by `PinchedLoops.ts` when its module evaluates (`null`
 * unregisters, for a test of the not-yet-loaded path).
 * @internal
 */
export function registerPinchedLoopsImpl(impl: PinchedLoopsImpl | null): void {
    registered = impl;
}

/**
 * Load (once) rule 32's reading.
 * @internal
 */
export function loadPinchedLoops(): Promise<void> {
    return pinchedLoopsPart();
}

const pinchedLoopsPart = kernelPart('pinched-loops', async () => {
    const mod = await import('./PinchedLoops');
    // Read while the module is still evaluating (it imports this one, and
    // a static import of it started the load): it registers itself when it
    // finishes, and a later call loads again until it has.
    const impl = mod.PINCHED_LOOPS_IMPL as PinchedLoopsImpl | undefined;
    if (impl) registerPinchedLoopsImpl(impl);
}, () => registered !== null);

/**
 * The registered implementation, or `null` (and the load started).
 * @internal
 */
export function pinchedLoopsImplOrNull(): PinchedLoopsImpl | null {
    if (!registered) void loadPinchedLoops().catch(() => undefined);
    return registered;
}

void loadPinchedLoops().catch(() => undefined);
