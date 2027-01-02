// A sector base whose arc's two ends lie within the linear tolerance
// (#1782): one that thin has no area and is refused; one that near a whole
// turn is a disc. Both were built with their straight sides on each other,
// a fold the validator reports.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query, validate } from '../../kernel/core';

const sector = (sweepDegrees: number, radius = 1) => ({ kind: 'sector' as const, center: [0, -1, 0] as [number, number, number], rim: [radius, -1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], sweepDegrees });

describe('sector base ends', () => {
    it.each([1e-6, 1e-5])('a %s° sector is refused as having no area', async (deg) => {
        await loadKernel();
        const r = await draw.cuboid(new Model(), { base: sector(deg), height: -1 });
        expect(r.ok ? null : r.error.code).toBe('degenerate-base');
    });

    it.each([1e-4, 1e-3, 90, 359.9, 359.999])('a %s° sector builds a valid solid', async (deg) => {
        await loadKernel();
        const m = new Model();
        expect((await draw.cuboid(m, { base: sector(deg), height: -1 })).ok).toBe(true);
        expect((await validate(m)).problems).toEqual([]);
        expect(query(m).massProperties()!.shells![0].volume!).toBeCloseTo(Math.PI * deg / 360, 9);
    });

    it.each([359.9999, 359.99999, 359.9999999])('a %s° sector is a whole disc', async (deg) => {
        await loadKernel();
        const m = new Model();
        expect((await draw.cuboid(m, { base: sector(deg), height: -1 })).ok).toBe(true);
        expect((await validate(m)).problems).toEqual([]);
        expect(query(m).faceIds()).toHaveLength(3);
        expect(query(m).massProperties()!.shells![0].volume!).toBeCloseTo(Math.PI, 9);
    });

    it('reads the tolerance of the model it is drawn into', async () => {
        await loadKernel();
        const m = new Model();
        expect((await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[500, 500, 0], [1500, 500, 0], [1500, 1500, 0], [500, 1500, 0]] }, height: 1000 })).ok).toBe(true);
        const r = await draw.cuboid(m, { base: sector(1e-3), height: -1 });
        expect(r.ok ? null : r.error.code).toBe('degenerate-base');
        expect((await draw.cuboid(m, { base: sector(1), height: -1 })).ok).toBe(true);
        expect((await validate(m)).problems).toEqual([]);
    });

    it('reads the distance to a small part far away, as the validator does', async () => {
        await loadKernel();
        const m = new Model();
        expect((await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[1000, 1000, 0], [1001, 1000, 0], [1001, 1001, 0], [1000, 1001, 0]] }, height: 1 })).ok).toBe(true);
        const r = await draw.cuboid(m, { base: sector(1e-3), height: -1 });
        expect(r.ok ? null : r.error.code).toBe('degenerate-base');
        expect((await validate(m)).problems).toEqual([]);
    });
});

