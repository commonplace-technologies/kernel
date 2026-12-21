// The model's words for reading, drawing, saving and loading it (plan: the
// model behind a handle, slice M4).
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, query, saveModel, tessellate, undo } from '../kernel/index';

const base = { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] } as const;

describe('query, tessellate, saveModel and loadModel', () => {
    it('read, draw, save and load a model, ids and history included', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base, height: 2.5 });

        const q = query(model);
        expect(q.counts()).toMatchObject({ faceCount: 6, edgeCount: 12, vertexCount: 8 });
        expect(q.massProperties()?.volume).toBeCloseTo(30, 9);
        expect(tessellate(model).frame({ curvature: false, faceDebug: false }).faces).toHaveLength(6);

        const loaded = loadModel(JSON.parse(JSON.stringify(saveModel(model))));
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(loaded.model).toBeInstanceOf(Model);
        expect(query(loaded.model).faceIds().sort()).toEqual(q.faceIds().sort());
        // A loaded model's history is its own, and empty.
        expect(undo(loaded.model)).toBe(false);
    });

    it('a document that is not a model does not load, and says why', () => {
        const loaded = loadModel({ format: 'something-else', formatVersion: '2026-01-01' });
        expect(loaded.ok).toBe(false);
        if (!loaded.ok) expect(loaded.error.code).toBe('not-a-mesh');
    });
});
