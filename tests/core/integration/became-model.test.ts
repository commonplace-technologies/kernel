/**
 * `became` through the model behind a handle: a host that holds a `Model`
 * and walks its history with `undo(model)` and `redo(model)` keeps every
 * id its table holds (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/655). The same
 * holds as `became-history.test.ts` holds through a verb context.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, redo, subtract, undo, type FaceBecame } from '../../../packages/kernel/src/kernel/index';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { saveMesh } from '../../../packages/kernel/src/core/half-edge/MeshDocument';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

async function box(model: Model, min: [number, number, number], max: [number, number, number]): Promise<void> {
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const r = await draw.cuboid(model, {
        base: { shape: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] },
        height: z1 - z0,
    });
    expect(r.ok).toBe(true);
}

const faceIds = (model: Model): string[] => kernelQuery(model).faceIds().slice().sort();
const lineFaces = (lines: readonly FaceBecame[]): string[] => lines.map((l) => l.face).sort();

describe('became on a Model, through undo(model) and redo(model)', () => {
    it('undo gives every id back; redo gives back the ids the edit made; an undone edit\'s ids are not drawn again', async () => {
        const model = new Model();
        await box(model, [0, 0, 0], [4, 4, 4]);
        const start = faceIds(model);
        const startDoc = JSON.stringify(saveMesh(model));

        const cut = await draw.line(model, { points: [[2, 0, 4], [2, 4, 4]] });
        expect(cut.ok).toBe(true);
        expect(cut.became.faces.map((l) => l.kind).sort()).toEqual(['kept', 'split']);
        const made = cut.created.faces.slice().sort();
        expect(made).toHaveLength(1);
        const after = faceIds(model);

        expect(undo(model)).toBe(true);
        expect(faceIds(model)).toEqual(start);
        expect(JSON.stringify(saveMesh(model))).toBe(startDoc);

        expect(redo(model)).toBe(true);
        expect(faceIds(model)).toEqual(after);
        for (const id of lineFaces(cut.became.faces)) expect(faceIds(model)).toContain(id);

        expect(undo(model)).toBe(true);
        const again = await draw.line(model, { points: [[0, 2, 4], [4, 2, 4]] });
        expect(again.ok).toBe(true);
        for (const id of again.created.faces) expect(made).not.toContain(id);
        for (const id of again.created.halfEdges) expect(cut.created.halfEdges).not.toContain(id);
    });

    it('a Boolean of two models undone and redone: both models\' ids back where they were', async () => {
        const a = new Model();
        const b = new Model();
        await box(a, [0, 0, 0], [4, 4, 4]);
        await box(b, [2, 2, 2], [6, 6, 6]);
        const aStart = faceIds(a), bStart = faceIds(b);
        const bDoc = JSON.stringify(saveMesh(b));

        const r = await subtract(a, { other: b });
        expect(r.ok, r.error?.code).toBe(true);
        const after = faceIds(a);
        for (const l of r.became.faces) {
            if (l.kind !== 'removed') expect(after).toContain(l.face);
            for (const f of l.from) expect(aStart.includes(f) || bStart.includes(f), f).toBe(true);
        }
        // The other model is read, never changed.
        expect(JSON.stringify(saveMesh(b))).toBe(bDoc);

        expect(undo(a)).toBe(true);
        expect(faceIds(a)).toEqual(aStart);
        expect(redo(a)).toBe(true);
        expect(faceIds(a)).toEqual(after);
        expect(faceIds(b)).toEqual(bStart);
    });
});
