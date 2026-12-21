// What became of the bodies an edit touched (plan: the model behind a
// handle, D3, slice M5c): `became.bodies`, read from a body index kept up
// to date from the change journal.
import { describe, expect, it } from 'vitest';
import { Model, draw, erase, loadKernel, offset, query, subtract } from '../../../packages/kernel/src/kernel/index';
import { buildBodies, updateBodies } from '../../../packages/kernel/src/core/half-edge/BodyIndex';
import { meshOf } from '../../../packages/kernel/src/core/half-edge/ModelTable';
import { meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

const rect = (x0: number, x1: number, y0 = 0, y1 = 3) => ({ kind: 'rectangle', corners: [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]] } as const);
const ids = (model: Model) => query(model).bodies().map((b) => b.id).sort();

describe('became.bodies', () => {
    it('says a body was made, left alone when pushed, and removed when erased', async () => {
        await loadKernel();
        const model = new Model();
        const made = await draw.cuboid(model, { base: rect(0, 4), height: 2 });
        if (!made.ok) throw new Error(made.error.message);
        const [a] = ids(model);
        expect(made.became.bodies).toEqual([{ body: a, kind: 'made', from: [] }]);

        const top = query(model).pickFace([1, 1, 10], [0, 0, -1])!.faceId;
        const pushed = await offset(model, { mode: 'push', faceIds: [top], distance: 0.5 });
        expect(pushed.ok && pushed.became.bodies).toEqual([]);

        const second = await draw.cuboid(model, { base: rect(10, 12), height: 1 });
        if (!second.ok) throw new Error(second.error.message);
        const b = ids(model).find((id) => id !== a)!;
        expect(second.became.bodies).toEqual([{ body: b, kind: 'made', from: [] }]);

        const body = query(model).bodies().find((x) => x.id === b)!;
        const erased = await erase(model, { entityIds: [...body.faceIds, ...body.edgeIds] });
        if (!erased.ok) throw new Error(erased.error.message);
        expect(erased.became.bodies).toEqual([{ body: b, kind: 'removed', from: [] }]);
        expect(ids(model)).toEqual([a]);
    });

    it('says a body cut in two kept its id on the piece with its oldest face, the other split from it', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base: rect(0, 10), height: 2 });
        const [a] = ids(model);
        const cutter = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(cutter), { base: rect(4, 6, -1, 4), height: 4 });
        const cut = await subtract(model, { other: cutter });
        if (!cut.ok) throw new Error(cut.error.message);
        const after = ids(model);
        expect(after).toHaveLength(2);
        const lines = [...cut.became.bodies].sort((x, y) => x.kind.localeCompare(y.kind));
        const other = after.find((id) => id !== a);
        if (after.includes(a)) {
            expect(lines).toEqual([{ body: a, kind: 'kept', from: [a] }, { body: other, kind: 'split', from: [a] }]);
        } else {
            // The face that named the body went with the cut: both pieces are split from it.
            expect(lines.map((l) => [l.kind, l.from])).toEqual([['split', [a]], ['split', [a]]]);
        }
    });

    it('says two bodies joined by a line merged, the older one\'s id first', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base: rect(0, 4), height: 2 });
        await draw.cuboid(model, { base: rect(10, 12), height: 1 });
        const [a, b] = ids(model);
        const line = await draw.line(model, { points: [[4, 3, 2], [10, 3, 1]] });
        if (!line.ok) throw new Error(line.error.message);
        expect(ids(model)).toEqual([a]);
        expect(line.became.bodies).toEqual([{ body: a, kind: 'merged', from: [a, b] }]);
    });

    it('keeps its index equal to a fresh build through many edits', async () => {
        await loadKernel();
        const model = new Model();
        const mesh = meshOf(model);
        for (let i = 0; i < 6; i++) await draw.cuboid(model, { base: rect(i * 5, i * 5 + 3), height: 1 + i });
        for (let i = 0; i + 1 < 6; i++) await draw.line(model, { points: [[i * 5 + 3, 0, 0], [i * 5 + 5, 0, 0]] });
        updateBodies(mesh);
        const fresh = new Set([...buildBodies(mesh).vertexCell.values()].map((c) => c.id));
        expect([...fresh].sort()).toEqual(ids(model));
        expect(ids(model)).toHaveLength(1);
    });
});
