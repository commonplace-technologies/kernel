/**
 * ADR-110 — load the radial ring's checker and copier (`RadialRing.ts`,
 * off the first-paint path) before every test, so validator rule 29 runs
 * on any mesh a test builds with a stored ring, and a copy carries it.
 * `RadialRingCore` reports a stored ring as unchecked until this module
 * has loaded.
 */
import '../../packages/kernel/src/core/half-edge/RadialRing';

// ADR-110 phase 3 — the operations on an edge with more than one use
// (`RadialEdgeOps.ts`) import the kernel, so they are loaded only once the
// test file has registered its mocks (a module-level import here would
// bind the kernel before a test's `vi.mock('uuid')` or
// `vi.mock('./DevelopedArcCore')` could take effect).
import { beforeAll } from 'vitest';

beforeAll(async () => {
    await import('../../packages/kernel/src/core/half-edge/RadialEdgeOps');
});
