/**
 * Register the edit lane (`EditLane.ts`, its first-paint rule) before every
 * test, as the app does on idle and the kernel entry does statically. In
 * a `beforeAll`, as `toleranceRule.ts` is, so a test file's mocks are
 * registered first.
 */
import { beforeAll } from 'vitest';

beforeAll(async () => {
    const { loadEditLane } = await import('../../packages/kernel/src/core/half-edge/EditLane');
    await loadEditLane();
});
