/**
 * The eager seam for {@link computeFaceSurfaceArea} (`FaceArea.ts`), which
 * rides in its own lazy chunk off the first-paint path. The Inspector asks
 * {@link faceSurfaceAreaOrNull}; until the chunk lands it gets `null` (and
 * the load is started), and re-resolves once {@link loadFaceArea} settles.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPart } from '../kernelPart';

type FaceAreaModule = typeof import('./FaceArea');

let loaded: FaceAreaModule | null = null;

/**
 * Load (once) the face-area module.
 * @internal
 */
export const loadFaceArea = kernelPart('face-area', () => import('./FaceArea').then((m) => (loaded = m)));

/**
 * The true surface area of `face` (see `FaceArea.computeFaceSurfaceArea`),
 * or `null` while its module is still loading — the load is started.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function faceSurfaceAreaOrNull(mesh: HalfEdgeMesh, face: Face): number | null {
    if (!loaded) {
        void loadFaceArea().catch(() => undefined);
        return null;
    }
    return loaded.computeFaceSurfaceArea(mesh, face);
}
