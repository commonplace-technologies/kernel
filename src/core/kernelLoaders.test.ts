// The public per-capability loaders, tolerance settings and the lane-free
// entry (docs/kernel/LOADING.md).
import { describe, expect, it } from 'vitest';
import * as core from '../kernel/core';
import * as entry from '../kernel/index';
import {
    curveEvaluatorLoaded,
    curvedOffsetHeld,
    curvedOffsetLoaded,
    imprintLoaded,
    loadCurveEvaluator,
    loadCurvedOffset,
    loadImprint,
    loadSurfaceArea,
    loadSweepAlongPath,
    surfaceAreaLoaded,
    sweepAlongPathLoaded,
} from './kernelLoaders';
import { KERNEL_TOLERANCES, configureTolerances, toleranceSettings } from './toleranceSettings';
import { LINEAR_REL, PLANARITY_REL } from './math/ScaleRelativeTolerance';

describe('the lane-free entry', () => {
    it('exports the same names as the package entry', () => {
        expect(Object.keys(core).sort()).toEqual(Object.keys(entry).sort());
        for (const name of ['HalfEdgeMesh', 'kernelQuery', 'loadKernel', 'loadEditLane', 'configureTolerances'] as const) {
            expect(core[name]).toBe(entry[name]);
        }
    });
});

describe('per-capability loaders', () => {
    it.each([
        ['curve evaluator', loadCurveEvaluator, curveEvaluatorLoaded],
        ['imprint', loadImprint, imprintLoaded],
        ['surface area', loadSurfaceArea, surfaceAreaLoaded],
        ['sweep along path', loadSweepAlongPath, sweepAlongPathLoaded],
    ] as const)('%s: resolves to nothing, then reads loaded', async (_name, load, loaded) => {
        await expect(load()).resolves.toBeUndefined();
        expect(loaded()).toBe(true);
        // Loading again is the same load.
        await expect(load()).resolves.toBeUndefined();
    });

    it('curved offset loads unless the build holds it', async () => {
        expect(curvedOffsetHeld()).toBe(false);
        await expect(loadCurvedOffset()).resolves.toBeUndefined();
        expect(curvedOffsetLoaded()).toBe(true);
    }, 60_000);
});

describe('tolerance settings', () => {
    it('defaults are the kernel\'s own, frozen', () => {
        expect(KERNEL_TOLERANCES.linearRatio).toBe(LINEAR_REL);
        expect(KERNEL_TOLERANCES.planarityRatio).toBe(PLANARITY_REL);
        expect(Object.isFrozen(KERNEL_TOLERANCES)).toBe(true);
    });

    it('configures the named multipliers, ignores bad values, and restores', () => {
        const before = toleranceSettings();
        try {
            expect(configureTolerances({ linearRatio: 2e-6 })).toEqual({ linearRatio: 2e-6, planarityRatio: before.planarityRatio });
            expect(configureTolerances({ planarityRatio: 0.02, linearRatio: Number.NaN })).toEqual({ linearRatio: 2e-6, planarityRatio: 0.02 });
            expect(configureTolerances({ linearRatio: -1, planarityRatio: 0 })).toEqual({ linearRatio: 2e-6, planarityRatio: 0.02 });
            expect(configureTolerances(KERNEL_TOLERANCES)).toEqual({ linearRatio: LINEAR_REL, planarityRatio: PLANARITY_REL });
        } finally {
            configureTolerances(before);
        }
    });

    it('still reads and takes the earlier …Rel names, hidden from keys', () => {
        const before = toleranceSettings();
        try {
            const now = configureTolerances({ linearRel: 3e-6 });
            expect(now.linearRatio).toBe(3e-6);
            expect(now.linearRel).toBe(3e-6);
            expect(KERNEL_TOLERANCES.resolutionRel).toBe(KERNEL_TOLERANCES.resolutionRatio);
            expect(Object.keys(now)).toEqual(['linearRatio', 'planarityRatio']);
        } finally {
            configureTolerances(before);
        }
    });
});
