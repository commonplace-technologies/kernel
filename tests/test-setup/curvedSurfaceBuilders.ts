/**
 * Load the curved-surface builders (`CurvedSurfaceBuilders.ts`, off the
 * first-paint path) before every test, so a test that extrudes, lofts or
 * revolves through `HalfEdgeMesh`'s facade finds them registered
 * (`CurvedSurfaceBuildersCore.ts`).
 *
 * The builders import the kernel and `uuid`, so they are loaded only once
 * the test file has registered its mocks (a module-level import here would
 * bind them before a test's `vi.mock('uuid')` could take effect).
 */
import { beforeAll } from 'vitest';
import { loadCurvedSurfaceBuilders } from '../../packages/kernel/src/core/half-edge/CurvedSurfaceBuildersCore';

beforeAll(async () => {
    await loadCurvedSurfaceBuilders();
});
