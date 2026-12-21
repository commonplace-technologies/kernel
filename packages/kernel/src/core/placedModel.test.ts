// Readers hand over models, writers take them (plan: the model behind a
// handle, D5, slices M6 and M8): `PlacedModel`, `{ model, matrix }`.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query } from '../kernel/index';
import { readStep, writeStep } from '../../../kernel-step/src/stepApi';
import { readStl, writeStl } from '../../../kernel-stl/src/stlApi';
import { readFold, writeFold } from '../../../kernel-fold/src/foldApi';

const base = { kind: 'rectangle', corners: [[0, 0, 0], [0.4, 0, 0], [0.4, 0.3, 0], [0, 0.3, 0]] } as const;

async function cuboid(): Promise<Model> {
    await loadKernel();
    const model = new Model();
    const r = await draw.cuboid(model, { base, height: 0.2 });
    if (!r.ok) throw new Error(r.error.message);
    return model;
}

describe('PlacedModel', () => {
    it('STEP: a model written is read back as a model, and nothing else', async () => {
        const model = await cuboid();
        const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1];
        const written = writeStep([{ model, matrix: moved }], { timestamp: new Date(0) });
        expect(Object.keys(written).sort()).toEqual(['ledger', 'ok', 'text']);
        const r = await readStep(new TextEncoder().encode(written.text));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.bodies).toHaveLength(1);
        const [b] = r.bodies;
        expect(b.model).toBeInstanceOf(Model);
        expect('mesh' in b).toBe(false);
        expect(query(b.model).counts()).toMatchObject({ faceCount: 6 });
    });

    it('STL: writes a placed model, and reads models', async () => {
        const model = await cuboid();
        const a = writeStl([{ model }]);
        expect(a.ok).toBe(true);
        expect(Object.keys(a).sort()).toEqual(['bytes', 'ledger', 'ok']);
        const r = await readStl(a.bytes);
        if (!r.ok) throw new Error(r.error.message);
        for (const body of r.bodies) {
            expect(body.model).toBeInstanceOf(Model);
            expect('mesh' in body).toBe(false);
        }
    });

    it('FOLD: writes a model, and reads a model', async () => {
        await loadKernel();
        const sheet = new Model();
        const r0 = await draw.rectangle(sheet, { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] });
        if (!r0.ok) throw new Error(r0.error!.message);
        const a = writeFold(sheet);
        if (!a.ok) throw new Error('not written');
        expect('note' in a).toBe(false);
        const read = await readFold(a.text);
        if (!read.ok) throw new Error(read.error.message);
        expect(read.model).toBeInstanceOf(Model);
        expect('mesh' in read).toBe(false);
    });
});
