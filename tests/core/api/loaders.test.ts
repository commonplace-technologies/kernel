/**
 * The `./core` entry's loaded-yet questions, in a module graph that
 * imports only `./core`, so nothing has loaded the parts before the test.
 */
import { describe, expect, it } from 'vitest';
import { editLaneLoaded, geometryClassLoaded, loadEditLane, loadGeometryClass } from '@commonplace-technologies/kernel/core';

describe('the loaders on ./core', () => {
    it('geometryClassLoaded is false until loadGeometryClass settles, then true', async () => {
        expect(geometryClassLoaded()).toBe(false);
        const loading = loadGeometryClass();
        expect(geometryClassLoaded()).toBe(false);
        await loading;
        expect(geometryClassLoaded()).toBe(true);
        await loadGeometryClass();
        expect(geometryClassLoaded()).toBe(true);
    });

    it('editLaneLoaded is true once loadEditLane settles, and stays', async () => {
        // The test setup has loaded the edit lane already, so this checks the settled side only.
        await loadEditLane();
        expect(editLaneLoaded()).toBe(true);
        await loadEditLane();
        expect(editLaneLoaded()).toBe(true);
    });
});
