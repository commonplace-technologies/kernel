/**
 * Validator rule 36 — load the coincident-face reading (`CoincidentFaces.ts`,
 * off the first-paint path) before every test, so the rule runs on any
 * mesh a test builds.
 * `CoincidentFacesCore` skips the rule until it has loaded.
 *
 * Loaded in a `beforeAll`, after the test file has registered its mocks
 * (a module-level import here would bind the kernel before a test's
 * `vi.mock('uuid')` could take effect, as in `radialRing.ts`).
 */
import { beforeAll } from 'vitest';

beforeAll(async () => {
    const { loadCoincidentFaces } = await import('../../packages/kernel/src/core/half-edge/CoincidentFacesCore');
    await loadCoincidentFaces();
});
