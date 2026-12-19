// Readers hand over models, writers take them (plan: the model behind a
// handle, D5, slice M6): `PlacedModel`, `{ model, matrix }`, beside the
// older `{ mesh, matrix }` until the removal release.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, query, viewDrawing } from '../kernel/index';
import { meshOf } from './half-edge/ModelTable';
import { readStep, writeStep } from './stepApi';
import { readStl, writeStl } from './stlApi';
import { readFold, writeFold } from './foldApi';

const base = { shape: 'rectangle', corners: [[0, 0, 0], [0.4, 0, 0], [0.4, 0.3, 0], [0, 0.3, 0]] } as const;

async function cuboid(): Promise<Model> {
    await loadKernel();
    const model = new Model();
    const r = await draw.cuboid(model, { base, height: 0.2 });
    if (!r.ok) throw new Error(r.error.message);
    return model;
}

describe('PlacedModel', () => {
    it('STEP: a model written is read back as a model, its mesh beside it', async () => {
        const model = await cuboid();
        const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1];
        const written = writeStep([{ model, matrix: moved }], { timestamp: new Date(0) });
        const r = await readStep(new TextEncoder().encode(written.text));
        if (!r.ok) throw new Error(r.message);
        expect(r.bodies).toHaveLength(1);
        const [b] = r.bodies;
        expect(b.model).toBeInstanceOf(Model);
        expect(meshOf(b.model)).toBe(b.mesh);
        expect(query(b.model).counts()).toMatchObject({ faceCount: 6 });
        // The older shape still writes the same file.
        expect(writeStep([{ mesh: meshOf(model), matrix: moved }], { timestamp: new Date(0) }).text).toBe(written.text);
    });

    it('STL: writes a placed model as it writes the body of the older shape, and reads models', async () => {
        const model = await cuboid();
        const a = writeStl([{ model }]);
        const b = writeStl([{ mesh: meshOf(model) }]);
        expect(a.ok && b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        expect([...a.bytes]).toEqual([...b.bytes]);
        const r = await readStl(a.bytes);
        if (!r.ok) throw new Error(r.message);
        for (const body of r.bodies) expect(meshOf(body.model)).toBe(body.mesh);
    });

    it('FOLD: writes a model as it writes its mesh, and reads a model', async () => {
        await loadKernel();
        const sheet = new Model();
        const r0 = await draw.rectangle(sheet, { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] });
        if (!r0.ok) throw new Error(r0.error.message);
        const a = writeFold(sheet);
        const b = writeFold(meshOf(sheet));
        if (!a.ok || !b.ok) throw new Error('not written');
        expect(a.text).toBe(b.text);
        const read = await readFold(a.text);
        if (!read.ok) throw new Error(read.error.message);
        expect(meshOf(read.model)).toBe(read.mesh);
    });

    it('a view drawing takes placed models', async () => {
        const model = await cuboid();
        const direction = [-1, 1, -0.8] as [number, number, number];
        const placed = viewDrawing([{ model }], { direction });
        const older = viewDrawing([{ mesh: meshOf(model) }], { direction });
        expect(JSON.stringify(placed)).toBe(JSON.stringify(older));
    });
});
