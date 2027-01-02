/**
 * An inset or outset refused `too-far` names the largest amount that
 * builds as a number (`stops`), as a push refused `too-far` does, so a
 * host can offer it in its own units and words (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/1799).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, offset, query } from '../../kernel/index';

type Corner = [number, number, number];
const rect = (x0: number, y0: number, x1: number, y1: number): Corner[] => [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]];

describe('offset too-far: stops for an inset', () => {
    beforeAll(async () => {
        await loadKernel();
    });

    it('a 4 by 3 sheet inset by 5 is refused with stops [1.5]', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: rect(0, 0, 4, 3) });
        const r = await offset(model, { mode: 'inset', faceIds: query(model).faceIds(), distance: 5 });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error!.stops![0]).toBeCloseTo(1.5, 9);
        // The stop builds.
        const at = await offset(model, { mode: 'inset', faceIds: query(model).faceIds(), distance: r.error!.stops![0] });
        expect(at.ok).toBe(true);
    });

    it('an inset that would cross an opening stops short of it', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: rect(0, 0, 10, 10) });
        await draw.rectangle(model, { corners: rect(4, 4, 6, 6) });
        const q = query(model);
        const outer = q.faceIds().find((id) => q.face(id).holes.length > 0)!;
        const r = await offset(model, { mode: 'inset', faceIds: [outer], distance: 5 });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toHaveLength(1);
        const [stop] = r.error!.stops!;
        expect(stop).toBeGreaterThan(0);
        expect(stop).toBeLessThanOrEqual(4);
    });
});
