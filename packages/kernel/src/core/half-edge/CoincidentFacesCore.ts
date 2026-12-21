/**
 * The eager seam of validator rule 36 (`CoincidentFaces.ts`, off the
 * first-paint path).
 *
 * The rule's reading lives in its own chunk, which starts loading when
 * this module evaluates. Until it has loaded the rule reports nothing, as
 * before the rule existed. Under vitest a setup file loads it for every
 * test (`tests/test-setup/coincidentFaces.ts`); `loadKernel` loads it for a
 * headless host.
 *
 * @module
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPart } from '../kernelPart';

/**
 * What `CoincidentFaces.ts` provides.
 * @internal
 */
export interface CoincidentFacesImpl {
    /**
     * Rule 36's messages, one per coincident vertex or face pair; with
     * `flatOverlap`, also rule 36c's (flat faces sharing area in one plane).
     */
    checkCoincidentFaces(mesh: HalfEdgeMesh, opts?: { flatOverlap?: boolean }): string[];
    /** Rule 36b's coincident face pairs, by face id. */
    coincidentFacePairs(mesh: HalfEdgeMesh): [string, string][];
}

let registered: CoincidentFacesImpl | null = null;

/**
 * Called by `CoincidentFaces.ts` when its module evaluates (`null`
 * unregisters, for a test of the not-yet-loaded path).
 * @internal
 */
export function registerCoincidentFacesImpl(impl: CoincidentFacesImpl | null): void {
    registered = impl;
}

/**
 * Load (once) rule 36's reading.
 * @internal
 */
export function loadCoincidentFaces(): Promise<void> {
    return coincidentFacesPart();
}

const coincidentFacesPart = kernelPart('coincident-faces', async () => {
    const mod = await import('./CoincidentFaces');
    // Read while the module may still be evaluating (it imports this
    // one): it registers itself when it finishes, and a later call loads
    // again until it has.
    const impl = mod.COINCIDENT_FACES_IMPL as CoincidentFacesImpl | undefined;
    if (impl) registerCoincidentFacesImpl(impl);
}, () => registered !== null);

/**
 * The registered implementation, or `null` (and the load started).
 * @internal
 */
export function coincidentFacesImplOrNull(): CoincidentFacesImpl | null {
    if (!registered) void loadCoincidentFaces().catch(() => undefined);
    return registered;
}

void loadCoincidentFaces().catch(() => undefined);
