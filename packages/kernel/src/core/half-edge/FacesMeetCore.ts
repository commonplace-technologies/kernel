/**
 * The eager seam of validator rule 45 (`FacesMeet.ts`, off the
 * first-paint path): two faces that share no edge do not pass through
 * each other.
 *
 * The rule is opt-in (`validateMesh`'s `checkFacesMeet`), and its reading
 * lives in its own chunk, loaded on first use. Until it has loaded the
 * rule reports nothing; a caller that asks for it awaits
 * {@link loadFacesMeet} first, as `loadKernel` does for a headless host.
 *
 * @module
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPart } from '../kernelPart';

/**
 * What `FacesMeet.ts` provides.
 * @internal
 */
export interface FacesMeetImpl {
    /** Rule 45's messages, one per pair of faces that share no edge and pass through each other. */
    checkFacesMeet(mesh: HalfEdgeMesh, opts?: { band?: number; faces?: ReadonlySet<string>; met?: Map<string, number> }): string[];
}

let registered: FacesMeetImpl | null = null;

/**
 * Called by `FacesMeet.ts` when its module evaluates (`null` unregisters).
 * @internal
 */
export function registerFacesMeetImpl(impl: FacesMeetImpl | null): void {
    registered = impl;
}

const facesMeetPart = kernelPart('faces-meet', async () => {
    const mod = await import('./FacesMeet');
    const impl = mod.FACES_MEET_IMPL as FacesMeetImpl | undefined;
    if (impl) registerFacesMeetImpl(impl);
}, () => registered !== null);

/**
 * Load (once) rule 45's reading.
 * @internal
 */
export function loadFacesMeet(): Promise<void> {
    return facesMeetPart();
}

/**
 * The registered implementation, or `null` (and the load started).
 * @internal
 */
export function facesMeetImplOrNull(): FacesMeetImpl | null {
    if (!registered) void loadFacesMeet().catch(() => undefined);
    return registered;
}
