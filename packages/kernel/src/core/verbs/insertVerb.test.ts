// `insert`: another model's solids, sheets, loose edges and points, moved
// by a rotation and a translation, as one undo step.
import { describe, expect, it } from 'vitest';
import { Model, draw, insert, loadKernel, loadModel, query, revolve, saveModel, sweep, undo, validate } from '../../kernel/experimental';

type P = [number, number, number];
const square = (x: number, y = 0): P[] => [[x, y, 0], [x + 2, y, 0], [x + 2, y + 2, 0], [x, y + 2, 0]];
const shift = (x: number, y: number, z: number) => ({ elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1] });

async function part() {
    const p = new Model();
    await draw.cuboid(p, { base: { kind: 'rectangle', corners: square(0) }, height: 1 });
    await draw.rectangle(p, { corners: square(5) });
    await draw.line(p, { points: [[0, 5, 0], [3, 5, 0], [3, 8, 0]] });
    await draw.circle(p, { center: [10, 1, 0], radius: 1 });
    return p;
}

describe('insert', () => {
    it('brings in a solid, a sheet, loose edges and a disc, moved, in one undo step', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: square(0) }, height: 1 });
        const other = await part();
        const before = JSON.stringify(saveModel(other).mesh);
        const r = await insert(model, { other, matrix: shift(0, 20, 0) });
        expect(r.ok).toBe(true);
        const q = query(model);
        const o = query(other).counts();
        expect(q.counts()).toEqual({ faceCount: 6 + o.faceCount, edgeCount: 12 + o.edgeCount, vertexCount: 8 + o.vertexCount });
        expect(q.bounds()!.max[1]).toBeCloseTo(28, 9);
        const shells = q.massProperties()!.shells!.filter((s) => s.closed);
        expect(shells.map((s) => s.volume!).sort()).toEqual([4, 4].map((v) => expect.closeTo(v, 9)));
        expect((await validate(model)).problems).toEqual([]);
        expect(r.created.faces).toHaveLength(o.faceCount);
        expect(r.became.faces.every((l) => l.kind === 'made')).toBe(true);
        expect(JSON.stringify(saveModel(other).mesh)).toBe(before);
        expect(undo(model)).toBe(true);
        expect(q.counts()).toEqual({ faceCount: 6, edgeCount: 12, vertexCount: 8 });
    });

    it('a copy of the model itself comes in under new ids, apart from the original', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: square(0) }, height: 1 });
        const copy = loadModel(saveModel(model));
        if (!copy.ok) throw new Error('not loaded');
        const ids = new Set(query(model).faceIds());
        const r = await insert(model, { other: copy.model, matrix: shift(1, 0, 0) });
        expect(r.ok).toBe(true);
        const q = query(model);
        expect(q.faceIds()).toHaveLength(12);
        expect(r.created.faces.some((f) => ids.has(f))).toBe(false);
        // Overlapping, they stay two solids.
        expect(q.bodies()).toHaveLength(2);
        expect((await validate(model)).problems).toEqual([]);
        expect(query(copy.model).faceIds().every((f) => ids.has(f))).toBe(true);
    });

    it('brings in curved solids with their records: a revolved ring and a swept pipe', async () => {
        await loadKernel();
        const other = new Model();
        const profile = await draw.line(other, { points: [[2, 0, 0], [3, 0, 0], [3, 0, 1], [2, 0, 1]], closed: true });
        await revolve(other, { profile: { kind: 'face', faceId: profile.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 });
        const ring = await draw.circle(other, { center: [0, 10, 0], radius: 0.2, normal: [1, 0, 0] });
        const rail = await draw.line(other, { points: [[0, 10, 0], [3, 10, 0], [3, 13, 0]] });
        await sweep(other, { profileFaceId: ring.created.faces[0], pathEdgeIds: rail.value!.halfEdgeIds });
        const volumes = (m: Model) => query(m).massProperties()!.shells!.map((s) => s.volume!).sort((a, b) => a - b);
        const model = new Model();
        await draw.cuboid(model, { base: { kind: 'rectangle', corners: square(20) }, height: 1 });
        const r = await insert(model, { other, matrix: shift(0, 0, 5) });
        expect(r.ok).toBe(true);
        expect(volumes(model)).toEqual([...volumes(other), 4].sort((a, b) => a - b).map((v) => expect.closeTo(v, 9)));
        expect((await validate(model)).problems).toEqual([]);
        const again = loadModel(saveModel(model));
        expect(again.ok && volumes(again.model)).toEqual(volumes(model).map((v) => expect.closeTo(v, 9)));
    });

    it('left without a matrix, the other model comes in where it is', async () => {
        await loadKernel();
        const model = new Model();
        const other = await part();
        const r = await insert(model, { other });
        expect(r.ok).toBe(true);
        expect(query(model).bounds()).toEqual(query(other).bounds());
    });

    it('refuses the model itself and a scale', async () => {
        await loadKernel();
        const model = await part();
        const self = await insert(model, { other: model });
        expect(self.ok).toBe(false);
        expect(self.error).toMatchObject({ code: 'same-operand', message: 'A model cannot be inserted into itself. Insert a copy of it: extract or clone it first.' });
        const scaled = await insert(model, { other: await part(), matrix: { elements: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] } });
        expect(scaled.ok).toBe(false);
        expect(scaled.error).toMatchObject({ code: 'not-rigid', message: 'Insert takes a rotation and a translation only.' });
    });
});
