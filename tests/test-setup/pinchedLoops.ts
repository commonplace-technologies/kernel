/**
 * Validator rule 32 — load the pinched-loop reading (`PinchedLoops.ts`,
 * off the first-paint path) before every test, so the rule runs and
 * `detectFace`'s guard holds on any mesh a test builds.
 * `PinchedLoopsCore` skips both until this module has loaded.
 *
 * Loaded in a `beforeAll`, after the test file has registered its mocks
 * (a module-level import here would bind the kernel before a test's
 * `vi.mock('uuid')` could take effect, as in `radialRing.ts`).
 */
import { beforeAll } from 'vitest';

beforeAll(async () => {
    const { loadPinchedLoops } = await import('../../packages/kernel/src/core/half-edge/PinchedLoopsCore');
    await loadPinchedLoops();
});
