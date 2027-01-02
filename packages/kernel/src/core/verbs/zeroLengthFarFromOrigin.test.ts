// At millimeter survey coordinates (4.4e9) a 1 mm revolve axis, loft
// profile or hole was read as having no length: the kernel's zero-length
// test was 1e-9 of the coordinates, far above their rounding.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loft, offset, query, revolve, subtract, validate } from '../../kernel/core';

type P3 = [number, number, number];
const SITES = [[0, 0, 0], [4.8e8, 4.4e9, 1.6e6]];
const volume = (m: Model) => query(m).massProperties()!.shells![0].volume!;

describe('unit parts at a millimeter survey site', () => {
    it.each(SITES)('revolve about a unit axis at (%s, %s, %s)', async (x, y, z) => {
        await loadKernel();
        const P = (a: number, b: number, c: number): P3 => [x + a, y + b, z + c];
        const m = new Model();
        const r = await draw.rectangle(m, { corners: [P(1, 0, 0), P(2, 0, 0), P(2, 0, 1), P(1, 0, 1)] });
        if (!r.ok) throw new Error(r.error.message);
        const t = await revolve(m, { profile: { kind: 'face', faceId: r.created.faces[0] }, axis: { from: P(0, 0, 0), to: P(0, 0, 1) }, degrees: 90 });
        expect(t.ok).toBe(true);
        expect(volume(m)).toBeCloseTo(3 * Math.PI / 4, 6);
        expect((await validate(m)).problems).toEqual([]);
    });

    it.each(SITES)('loft between unit squares at (%s, %s, %s)', async (x, y, z) => {
        await loadKernel();
        const P = (a: number, b: number, c: number): P3 => [x + a, y + b, z + c];
        const m = new Model();
        const s = await draw.rectangle(m, { corners: [P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0)] });
        const t = await draw.rectangle(m, { corners: [P(0.25, 0.25, 1), P(0.75, 0.25, 1), P(0.75, 0.75, 1), P(0.25, 0.75, 1)] });
        if (!s.ok || !t.ok) throw new Error('the profiles did not draw');
        expect((await loft(m, { sourceFaceId: s.created.faces[0], targetFaceIds: [t.created.faces[0]] })).ok).toBe(true);
        expect(volume(m)).toBeCloseTo(7 / 12, 6);
    });

    it.each(SITES)('a round hole through a unit block at (%s, %s, %s)', async (x, y, z) => {
        await loadKernel();
        const P = (a: number, b: number, c: number): P3 => [x + a, y + b, z + c];
        const block = new Model();
        await draw.cuboid(block, { base: { kind: 'rectangle', corners: [P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0)] }, height: 1 });
        const pin = new Model();
        const c = await draw.circle(pin, { center: P(0.5, 0.5, -0.5), radius: 0.25, normal: [0, 0, 1] });
        if (!c.ok) throw new Error(c.error.message);
        await offset(pin, { mode: 'push', faceIds: [c.created.faces[0]], distance: 2 });
        expect((await subtract(block, { other: pin })).ok).toBe(true);
        expect(volume(block)).toBeCloseTo(1 - Math.PI / 16, 6);
    });
});
