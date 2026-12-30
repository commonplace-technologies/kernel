/**
 * Two argument mistakes answered by what is wrong (#1554): an empty id
 * list is said as the count it needs, and the options passed where
 * `paperModel` and `unfold` take the face ids name the argument order
 * rather than fail inside the kernel.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, canRun, draw, offset, paperModel, query, unfold } from '@commonplace-technologies/kernel';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); });

async function box(): Promise<Model> {
    const model = new Model();
    await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] }, height: 2 });
    return model;
}

describe('an empty or overfull id list says the count it needs (#1554)', () => {
    it('push with no face', async () => {
        const r = await offset(await box(), { mode: 'push', faceIds: [], distance: 1 });
        expect(r.error).toMatchObject({ code: 'invalid-operands', message: 'operands.faceIds needs at least 1 item.' });
    });

    it('push with two faces', async () => {
        const model = await box();
        const r = await offset(model, { mode: 'push', faceIds: query(model).faceIds().slice(0, 2), distance: 1 });
        expect(r.error).toMatchObject({ code: 'invalid-operands', message: 'operands.faceIds takes at most 1 item.' });
    });

    it('move with no face, chain with no edge, and canRun the same', async () => {
        const model = await box();
        expect((await offset(model, { mode: 'move', faceIds: [], distance: 1 })).error?.message).toBe('operands.faceIds needs at least 1 item.');
        expect((await offset(model, { mode: 'chain', edgeIds: [], distance: 1 })).error?.message).toBe('operands.edgeIds needs at least 1 item.');
        const check = await canRun(model, 'offset', { mode: 'push', faceIds: [] });
        expect(check).toMatchObject({ ok: false, error: { code: 'invalid-operands', message: 'operands.faceIds needs at least 1 item.' } });
    });
});

describe('the options where the face ids go (#1554)', () => {
    it('paperModel names the argument order', async () => {
        const model = await box();
        const wrong = paperModel as unknown as (m: Model, o: unknown) => unknown;
        expect(() => wrong(model, { paper: { size: 'A4' } })).toThrow(TypeError);
        expect(() => wrong(model, { paper: { size: 'A4' } })).toThrow(/^paperModel: the second argument is the face ids/);
        expect(() => paperModel(model, undefined, {})).not.toThrow();
    });

    it('unfold names the argument order', async () => {
        const model = await box();
        const wrong = unfold as unknown as (m: Model, o: unknown) => unknown;
        expect(() => wrong(model, { connect: false })).toThrow(/^unfold: the second argument is the face ids/);
    });
});
