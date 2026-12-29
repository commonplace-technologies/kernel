// Kernel issue 1551: an outline that meets a solid only at a corner stays
// lines (ADR-110 ruling 5); the draw verb says so with a `point-touch`
// warning instead of returning `ok` with nothing to tell the host.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel } from '../../kernel/experimental';

type P = [number, number, number];
const rectangle = { corners: [[4, 4, 0], [6, 4, 0], [6, 6, 0], [4, 6, 0]] as P[] };
const base = { kind: 'rectangle' as const, corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] as P[] };
const SENTENCE = 'The outline stays as lines: it meets a solid only at a corner. Draw it apart from the solid, or along one of its edges.';

async function box(): Promise<Model> {
    await loadKernel();
    const model = new Model();
    await draw.cuboid(model, { base, height: 2 });
    return model;
}

describe('a closed outline meeting a solid only at a corner (issue 1551)', () => {
    it('Rectangle stays lines and says why', async () => {
        const a = await draw.rectangle(await box(), rectangle);
        expect(a.ok).toBe(true);
        expect(a.created.faces).toHaveLength(0);
        expect(a.notices).toEqual([{ level: 'warning', code: 'point-touch', message: SENTENCE }]);
    });

    it('a closed Line does too; an open one says nothing', async () => {
        const model = await box();
        const open = await draw.line(model, { points: [[4, 4, 2], [7, 4, 2], [7, 7, 2]] });
        expect(open.ok && open.notices).toEqual([]);
        const closed = await draw.line(model, { points: [[4, 0, 2], [7, 0, 2], [7, -3, 2], [4, -3, 2]], closed: true });
        expect(closed.ok).toBe(true);
        expect(closed.created.faces).toHaveLength(0);
        expect(closed.notices.map((n) => n.code)).toEqual(['point-touch']);
    });

    it('beside a sheet, or along an edge of the solid, the face is made with no notice', async () => {
        await loadKernel();
        const sheet = new Model();
        await draw.rectangle(sheet, { corners: base.corners });
        const b = await draw.rectangle(sheet, rectangle);
        expect(b.created.faces).toHaveLength(1);
        expect(b.notices).toEqual([]);
        const along = await draw.rectangle(await box(), { corners: [[4, 0, 0], [6, 0, 0], [6, 4, 0], [4, 4, 0]] });
        expect(along.created.faces).toHaveLength(1);
        expect(along.notices).toEqual([]);
    });
});
