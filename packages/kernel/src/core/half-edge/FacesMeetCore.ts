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
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPart } from '../kernelPart';

/**
 * The faces that pass through another, by id: the triangles each one's
 * fill was `read` in, and the most of them that stand inside the box of a
 * face it crosses (`reached`).
 * @internal
 */
export type FacesMet = Map<string, { read: number; reached: number }>;

/**
 * The fill each face was read in, by id, for a caller that reads the same faces next.
 * @internal
 */
export type FacesFilled = Map<string, ArrayLike<number>>;

/**
 * What `FacesMeet.ts` provides.
 * @internal
 */
export interface FacesMeetImpl {
    /** Rule 45's messages, one per pair of faces that share no edge and pass through each other. */
    checkFacesMeet(mesh: HalfEdgeMesh, opts?: { band?: number; faces?: ReadonlySet<string>; met?: FacesMet; fills?: FacesFilled }): string[];
    /** Whether faces of `mesh` pass through each other that did not in the mesh `start` gives; `faces`: of these faces only. */
    crossesAnew(mesh: HalfEdgeMesh, start: () => HalfEdgeMesh, faces?: ReadonlySet<string>): boolean;
    /** How far `point`, on `face`'s fill, strays from its surface; `null` where that cannot be read. */
    strayAt(mesh: HalfEdgeMesh, face: Face, point: Vector3): number | null;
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
