// A circle, ellipse or sector base far from the origin draws when its radius is past
// the center's rounding, and is refused as too small, not thrown, when it
// is not. Its least radius was a multiple of the center's distance from
// the origin, so a 1 circle at 1e9 threw (#1777).
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, offset, query, validate } from '../../kernel/core';

describe('circle far from the origin', () => {
    it.each([0, 1e9, 1e10])('a 1 circle at %s draws and pushes to its cylinder', async (x) => {
        await loadKernel();
        const m = new Model();
        const c = await draw.circle(m, { center: [x, 0, 0], radius: 1 });
        if (!c.ok) throw new Error(c.error.message);
        expect((await offset(m, { mode: 'push', faceIds: [c.created.faces[0]], distance: 1 })).ok).toBe(true);
        expect(query(m).massProperties()!.shells![0].volume!).toBeCloseTo(Math.PI, 6);
        expect((await validate(m)).problems).toEqual([]);
    });

    it('an ellipse at 1e9 draws', async () => {
        await loadKernel();
        const m = new Model();
        const c = await draw.ellipse(m, { center: [1e9, 0, 0], axis: [2, 0, 0], secondRadius: 1, normal: [0, 0, 1] });
        expect(c.ok).toBe(true);
        expect(query(m).massProperties()!.area!).toBeCloseTo(2 * Math.PI, 6);
    });

    it('a radius within the center\'s rounding is refused as too small', async () => {
        await loadKernel();
        const c = await draw.circle(new Model(), { center: [1e9, 0, 0], radius: 1e-7 });
        expect(c.ok).toBe(false);
        expect(c.ok ? null : c.error.code).toBe('radius-too-small');
        const e = await draw.ellipse(new Model(), { center: [1e9, 0, 0], axis: [1e-7, 0, 0], secondRadius: 1, normal: [0, 0, 1] });
        expect(e.ok ? null : e.error.code).toBe('radius-too-small');
    });

    it('a sector base far out builds, and one whose rim is within its center\'s rounding is refused, not thrown', async () => {
        await loadKernel();
        const m = new Model();
        const ok = await draw.cuboid(m, { base: { kind: 'sector', center: [5, 5, 2e10], rim: [6, 5, 2e10], normal: [0, 0, 1], sweepDegrees: 90 }, height: 1 });
        expect(ok.ok).toBe(true);
        expect(query(m).massProperties()!.shells![0].volume!).toBeCloseTo(Math.PI / 4, 6);
        const tiny = await draw.cuboid(new Model(), { base: { kind: 'sector', center: [5, 5, 2e10], rim: [5.00001, 5, 2e10], normal: [0, 0, 1], sweepDegrees: 30 }, height: 1 });
        expect(tiny.ok ? null : tiny.error.code).toBe('degenerate-base');
    });
});
