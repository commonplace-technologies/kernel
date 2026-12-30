// `annotate`: a face's color and tags, one undo step, saved, and carried to
// the pieces of a split.
import { describe, expect, it } from 'vitest';
import { Model, annotate, canRun, draw, loadKernel, loadModel, query, saveModel, undo } from '../../kernel/experimental';

type P = [number, number, number];
const corners: P[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]];

async function plan() {
    await loadKernel();
    const model = new Model();
    await draw.rectangle(model, { corners });
    return { model, q: query(model), face: query(model).faceIds()[0] };
}

describe('annotate', () => {
    it("sets a face's color and tags in one undo step", async () => {
        const { model, q, face } = await plan();
        const r = await annotate(model, { faceIds: [face], color: '#b5533c', tags: ['brick', 'exterior'] });
        expect(r.ok).toBe(true);
        expect(q.face(face)).toMatchObject({ color: '#b5533c', tags: ['brick', 'exterior'] });
        expect(r.created.faces).toEqual([]);
        expect(undo(model)).toBe(true);
        expect(q.face(face)!.color).toBeUndefined();
        expect(q.face(face)!.tags).toBeUndefined();
    });

    it('leaves out what it is not given, and takes away null and []', async () => {
        const { model, q, face } = await plan();
        await annotate(model, { faceIds: [face], color: '#b5533c', tags: ['brick'] });
        await annotate(model, { faceIds: [face], tags: ['stone'] });
        expect(q.face(face)).toMatchObject({ color: '#b5533c', tags: ['stone'] });
        await annotate(model, { faceIds: [face], color: null });
        expect(q.face(face)!.color).toBeUndefined();
        expect(q.face(face)!.tags).toEqual(['stone']);
        await annotate(model, { faceIds: [face], tags: [] });
        expect(q.face(face)!.tags).toBeUndefined();
    });

    it('is saved, and carried to both pieces of a split', async () => {
        const { model, q, face } = await plan();
        await annotate(model, { faceIds: [face], color: '#b5533c', tags: ['brick'] });
        const loaded = loadModel(saveModel(model));
        if (!loaded.ok) throw new Error('not loaded');
        expect(query(loaded.model).face(face)).toMatchObject({ color: '#b5533c', tags: ['brick'] });
        const cut = await draw.line(model, { points: [[2, 0, 0], [2, 4, 0]] });
        expect(cut.ok).toBe(true);
        expect(q.faceIds()).toHaveLength(2);
        for (const f of q.faceIds()) expect(q.face(f)).toMatchObject({ color: '#b5533c', tags: ['brick'] });
    });

    it('refuses an id that is no face, and asks for a color or tags', async () => {
        const { model, q, face } = await plan();
        const edge = q.face(face)!.edgeIds[0];
        const r = await annotate(model, { faceIds: [face, edge], color: '#000' });
        expect(r.ok).toBe(false);
        expect(r.error).toMatchObject({ code: 'unknown-face' });
        expect(q.face(face)!.color).toBeUndefined();
        const neither = await annotate(model, { faceIds: [face] });
        expect(neither.ok).toBe(false);
        expect(neither.error?.code).toBe('invalid-operands');
        expect((await canRun(model, 'annotate', { faceIds: [face], tags: ['x'] })).ok).toBe(true);
    });
});
