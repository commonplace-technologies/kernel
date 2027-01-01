/**
 * The `./core` entry's loaded-yet questions, in a module graph that
 * imports only `./core`, so nothing has loaded the parts before the test.
 */
import { describe, expect, it, vi } from 'vitest';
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

    it('editLaneLoaded is false until loadEditLane settles, then true', async () => {
        // The test setup loads the edit lane, so read a fresh copy of the entry's module graph.
        vi.resetModules();
        const fresh = await import('@commonplace-technologies/kernel/core');
        expect(fresh.editLaneLoaded()).toBe(false);
        await fresh.loadEditLane();
        expect(fresh.editLaneLoaded()).toBe(true);
        await fresh.loadEditLane();
        expect(fresh.editLaneLoaded()).toBe(true);
        // The copy the test setup loaded says the same.
        await loadEditLane();
        expect(editLaneLoaded()).toBe(true);
    });
});
