/**
 * A refused Offset writes nothing to the console (#1553): a host runs a
 * dry run on every pointer move, so a drag past a face's limit wrote one
 * `console.warn` per preview. The refusal is in the result, and its
 * internal text, where it has one, in the error's `cause`.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Model, draw, offset, query } from '@commonplace-technologies/kernel';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); });
afterEach(() => { vi.restoreAllMocks(); });

const square = (x: number, y: number, w: number, d: number, z = 0) => ({
    corners: [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]] as [number, number, number][],
});

describe('a refused Offset is quiet (#1553)', () => {
    it('dry runs pushed past the solid write nothing to the console', async () => {
        const model = new Model();
        const q = query(model);
        await draw.cuboid(model, { base: { kind: 'rectangle', ...square(0, 0, 4, 4) }, height: 2 });
        const top = q.pickFace([1, 1, 9], [0, 0, -1])!.faceId;
        const warn = vi.spyOn(console, 'warn');
        const log = vi.spyOn(console, 'log');
        for (const distance of [-3, -4, -5, -6, -7]) {
            const r = await offset(model, { mode: 'push', faceIds: [top], distance }, { dryRun: true });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('too-far');
        }
        expect(warn).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
    });

    it('a refusal with internal text keeps it in `cause`, its message unchanged', async () => {
        const model = new Model();
        const q = query(model);
        await draw.cuboid(model, { base: { kind: 'rectangle', ...square(0, 0, 4, 4) }, height: 2 });
        const top = q.pickFace([1, 1, 9], [0, 0, -1])!.faceId;
        const warn = vi.spyOn(console, 'warn');
        const r = await offset(model, { mode: 'push', faceIds: [top], distance: -3 });
        expect(warn).not.toHaveBeenCalled();
        expect(r.ok).toBe(false);
        expect(r.error).toMatchObject({
            code: 'too-far',
            message: 'Too far: that push would remove the whole solid.',
            stops: [-2],
            cause: '(pushed 3, past the back: emptied at 2)',
        });
    });
});
