// `extract`: a new model holding just some entities of a model, under their
// ids; the model they came from is left as it was.
import { describe, expect, it } from 'vitest';
import { MeshHistory, Model, draw, extract, loadKernel, query, saveModel, undo, validate } from '../kernel/experimental';

type P = [number, number, number];
const square = (x: number, y = 0): P[] => [[x, y, 0], [x + 2, y, 0], [x + 2, y + 2, 0], [x, y + 2, 0]];

async function scene() {
    await loadKernel();
    const model = new Model();
    await draw.cuboid(model, { base: { kind: 'rectangle', corners: square(0) }, height: 1 });
    await draw.cuboid(model, { base: { kind: 'rectangle', corners: square(5) }, height: 1 });
    await draw.line(model, { points: [[0, 5, 0], [3, 5, 0], [3, 8, 0]] });
    await draw.rectangle(model, { corners: square(10) });
    return { model, q: query(model) };
}

describe('extract', () => {
    it('takes a solid out whole, ids kept, and leaves the model as it was', async () => {
        const { model, q } = await scene();
        const before = JSON.stringify(saveModel(model).mesh);
        const box = q.bodies()[0];
        const r = extract(model, { entityIds: box.faceIds });
        if (!r.ok) throw new Error(r.error.message);
        const p = query(r.model);
        expect(p.faceIds().sort()).toEqual([...box.faceIds].sort());
        expect(p.edgeIds().sort()).toEqual([...box.edgeIds].sort());
        expect(p.vertexIds().sort()).toEqual([...box.vertexIds].sort());
        expect(p.massProperties()!.shells![0]).toMatchObject({ closed: true });
        expect(p.massProperties()!.shells![0].volume!).toBeCloseTo(4, 9);
        expect((await validate(r.model)).problems).toEqual([]);
        expect(JSON.stringify(saveModel(model).mesh)).toBe(before);
    });

    it('takes a face with its edges and corners, loose edges with their ends, and a lone vertex', async () => {
        const { model, q } = await scene();
        const sheet = q.faceIds().find((f) => q.face(f)!.outline.every((v) => q.position(v)[0] >= 10))!;
        const wires = q.edgeIds().filter((e) => q.edge(e)!.wire);
        const r = extract(model, { entityIds: [sheet, ...wires] });
        if (!r.ok) throw new Error(r.error.message);
        expect(query(r.model).counts()).toEqual({ faceCount: 1, edgeCount: 6, vertexCount: 7 });
        expect((await validate(r.model)).problems).toEqual([]);
        const corner = q.face(sheet)!.outline[0];
        const lone = extract(model, { entityIds: [corner] });
        expect(lone.ok && query(lone.model).counts()).toEqual({ faceCount: 0, edgeCount: 0, vertexCount: 1 });
    });

    it('one face of a solid comes out as a sheet', async () => {
        const { model, q } = await scene();
        const top = q.bodies()[0].faceIds.find((f) => q.face(f)!.outline.every((v) => q.position(v)[2] === 1))!;
        const r = extract(model, { entityIds: [top] });
        if (!r.ok) throw new Error(r.error.message);
        expect(query(r.model).counts()).toEqual({ faceCount: 1, edgeCount: 4, vertexCount: 4 });
        expect((await validate(r.model)).problems).toEqual([]);
    });

    it('joins a shared history when given one', async () => {
        const { model, q } = await scene();
        const history = new MeshHistory();
        const r = extract(model, { entityIds: q.bodies()[0].faceIds }, { history });
        if (!r.ok) throw new Error(r.error.message);
        await draw.cuboid(r.model, { base: { kind: 'rectangle', corners: square(0, 10) }, height: 1 });
        expect(history.canUndo()).toBe(true);
        expect(undo(r.model)).toBe(true);
        expect(query(r.model).faceIds()).toHaveLength(6);
    });

    it('refuses no ids, and an id that names nothing', async () => {
        const { model, q } = await scene();
        expect(extract(model, { entityIds: [] })).toEqual({
            ok: false, error: { code: 'invalid-operands', message: 'entityIds needs at least 1 item.' },
        });
        const r = extract(model, { entityIds: [q.faceIds()[0], 'nothing'] });
        expect(r.ok).toBe(false);
        expect(!r.ok && r.error).toEqual({ code: 'unknown-entity', message: 'No vertex, edge or face has the id nothing.' });
    });
});
