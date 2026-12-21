/**
 * Load the arrangement before every test (ADR-080 W23): the app loads it
 * with its drawing tools, so a kernel draw fills its flat loops from the
 * arrangement (`FaceDetection.detectFromArrangement`) rather than by the
 * old detection. Loaded once the test file has registered its mocks, as
 * `curvedSurfaceBuilders.ts` is.
 *
 * Not for the files that test what happens before a lazily loaded chunk
 * arrives (the arrangement loads those chunks with it): a kernel draw
 * there fills no flat loop, and their fixtures make the faces themselves.
 */
import { beforeAll, expect } from 'vitest';
import { BEFORE_LOAD_TEST_FILES } from './beforeLoadFiles';

beforeAll(async () => {
    const path = expect.getState().testPath ?? '';
    if (BEFORE_LOAD_TEST_FILES.some((f) => path.endsWith(f))) return;
    await import('../../packages/kernel/src/core/arrangement/ArrangementFaceSync');
});
