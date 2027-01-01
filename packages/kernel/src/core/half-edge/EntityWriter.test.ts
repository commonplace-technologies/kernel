// Ids named after the writer a host gives (`loadKernel({ writer })`). In a
// file of its own: the writer holds for the rest of the process.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, query, saveModel } from '../../kernel/core';
import { WRITER_PATTERN, drawEntityIdsAs } from './EntityId';

const base = { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] } as const;
const square = (x: number) => ({ corners: [[x, 0, 0], [x + 1, 0, 0], [x + 1, 1, 0], [x, 1, 0]] } as const);

describe('a writer names the ids', () => {
    it('refuses a name that is not a writer\'s, and changes nothing', async () => {
        for (const bad of ['', 'z1', 'Ana', 'a-b', '9a', 'a'.repeat(25)]) {
            expect(WRITER_PATTERN.test(bad)).toBe(false);
            await expect(loadKernel({ writer: bad })).rejects.toThrow(/not a writer's name/);
        }
        const model = new Model();
        await draw.cuboid(model, { base, height: 1 });
        expect(query(model).faceIds().every((id) => /^z[0-9a-z]{7}_/.test(id))).toBe(true);
    });

    it('names every new face after the writer, and never one a load holds', async () => {
        await loadKernel({ writer: 'ana' });
        const model = new Model();
        await draw.cuboid(model, { base, height: 1 });
        const ids = query(model).faceIds();
        expect(ids.every((id) => id.startsWith('ana_'))).toBe(true);

        // Another session under the same writer, loading what this one saved.
        const saved = JSON.parse(JSON.stringify(saveModel(model)));
        const loaded = loadModel(saved);
        if (!loaded.ok) throw new Error(loaded.error.message);
        await draw.line(loaded.model, { points: [[1, 0, 1], [1, 1, 1]] });
        const fresh = query(loaded.model).faceIds().filter((id) => !ids.includes(id));
        expect(fresh).toHaveLength(1);
        expect(fresh[0]).toMatch(/^ana_/);
    });

    it('goes on past its own ids when the host names a writer it had before (kernel issue 1796)', async () => {
        const model = new Model();
        await loadKernel({ writer: 'cay' });
        await draw.rectangle(model, square(0));
        await loadKernel({ writer: 'dov' });
        await draw.rectangle(model, square(2));
        await loadKernel({ writer: 'cay' });
        const third = await draw.rectangle(model, square(4));
        expect(third.ok).toBe(true);
        expect(third.created.faces).toHaveLength(1);
        expect(query(model).counts().faceCount).toBe(3);
        expect(new Set(query(model).faceIds()).size).toBe(3);
    });

    it('goes on past a writer\'s ids a load read while another writer wrote', async () => {
        // A model gus drew in another session: this process has never named gus.
        const model = new Model();
        const restore = drawEntityIdsAs('gus', 0);
        try {
            await draw.rectangle(model, square(0));
        } finally {
            restore();
        }
        const saved = JSON.parse(JSON.stringify(saveModel(model)));
        await loadKernel({ writer: 'fay' });
        const loaded = loadModel(saved);
        if (!loaded.ok) throw new Error(loaded.error.message);
        await loadKernel({ writer: 'gus' });
        const next = await draw.rectangle(loaded.model, square(2));
        expect(next.created.faces).toHaveLength(1);
        expect(query(loaded.model).counts().faceCount).toBe(2);
    });
});
