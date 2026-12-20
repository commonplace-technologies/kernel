/**
 * ADR-126 — load validator rule 35 (`ToleranceRule.ts`) and the
 * operations on tolerances (`ToleranceOps.ts`), both off the first-paint
 * path, before every test, so the rule runs on any mesh a test builds and
 * a test that sets a tolerance by hand can transform it. In a
 * `beforeAll`, as `pinchedLoops.ts` is, so a test file's mocks are
 * registered first.
 */
import { beforeAll } from 'vitest';

beforeAll(async () => {
    const { loadToleranceOps, loadToleranceRule } = await import('../../packages/kernel/src/core/half-edge/EntityTolerance');
    await Promise.all([loadToleranceRule(), loadToleranceOps()]);
});
