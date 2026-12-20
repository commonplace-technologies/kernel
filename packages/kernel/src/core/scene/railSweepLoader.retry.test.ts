/**
 * A failed load of Offset's sweep and drill is
 * forgotten, so the next `loadRailSweep()` loads again. Before the loader
 * moved onto `kernelPart`, it kept the rejected promise (`loading ??=`)
 * and every later push that awaited it was refused for the life of the
 * process.
 */
import { describe, expect, it, vi } from 'vitest';

const carve = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../bsp/TrimmedRailSweep', () => ({ sweepMarker: 'sweep' }));
vi.mock('../bsp/TrimmedRailDrill', () => ({
    drillMarker: 'drill',
    loadExactCarve: () => {
        carve.calls++;
        return carve.calls === 1 ? Promise.reject(new Error('chunk fetch failed')) : Promise.resolve();
    },
}));

import { loadRailSweep, railSweepOrNull } from './railSweepLoader';

describe('loadRailSweep after a failed load', () => {
    it('loads again on the next call', async () => {
        await expect(loadRailSweep()).rejects.toThrow('chunk fetch failed');
        expect(railSweepOrNull()).toBeNull();
        const mod = (await loadRailSweep()) as unknown as Record<string, unknown>;
        expect(mod.sweepMarker).toBe('sweep');
        expect(mod.drillMarker).toBe('drill');
        expect(railSweepOrNull()).toBe(mod);
        expect(carve.calls).toBe(2);
    });
});
