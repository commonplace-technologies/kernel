/**
 * Two rectangles through each other share the line
 * they cross along (`SharedLines.ts`), which an edit works on as two
 * copies. Erasing every edge in one step erased one copy and the edges of
 * the other sheet at its end; settling the copies took the line's tip but
 * left its other end, a corner with no edge, where `docs/kernel/ERASE.md`
 * says such a corner goes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, erase, loadKernel, query, validate } from '../../kernel/core';

beforeAll(async () => { await loadKernel(); }, 60000);

/** A flat 6 × 6 rectangle, and an upright one through it whose side meets the flat one's inside at (2, 3, 0). */
async function crossed(): Promise<Model> {
    const model = new Model();
    await draw.rectangle(model, { corners: [[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0]] });
    await draw.rectangle(model, { corners: [[2, -1, -1], [2, 3, -1], [2, 3, 3], [2, -1, 3]] });
    return model;
}

describe('erasing two rectangles through each other (#1794)', () => {
    it('every edge in one erase leaves nothing', async () => {
        const model = await crossed();
        const q = query(model);
        const r = await erase(model, { entityIds: q.edgeIds() });
        expect(r.ok).toBe(true);
        expect(q.counts()).toMatchObject({ faceCount: 0, edgeCount: 0, vertexCount: 0 });
        expect(validate(model).ok).toBe(true);
    }, 60000);

    it('every edge and face in one erase leaves nothing', async () => {
        const model = await crossed();
        const q = query(model);
        const r = await erase(model, { entityIds: [...q.edgeIds(), ...q.faceIds()] });
        expect(r.ok).toBe(true);
        expect(q.counts()).toMatchObject({ faceCount: 0, edgeCount: 0, vertexCount: 0 });
    }, 60000);

    it('the shared line alone: both rectangles keep every corner', async () => {
        const model = await crossed();
        const q = query(model);
        const before = q.counts();
        const line = q.edgeIds().find((id) => q.edge(id)?.wire);
        expect(line).toBeDefined();
        const r = await erase(model, { entityIds: [line!] });
        expect(r.ok).toBe(true);
        expect(q.counts().faceCount).toBe(before.faceCount);
        // Every corner of both rectangles stays.
        const at = q.vertexIds().map((id) => q.position(id)?.join(','));
        for (const p of ['0,0,0', '6,0,0', '6,6,0', '0,6,0', '2,-1,-1', '2,3,-1', '2,3,3', '2,-1,3']) expect(at).toContain(p);
        expect(q.edgeIds().some((id) => q.edge(id)?.wire)).toBe(false);
        expect(validate(model).ok).toBe(true);
    }, 60000);
});
