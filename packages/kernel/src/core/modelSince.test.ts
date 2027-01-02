// A saved model's version and what became of its ids since the version it
// was copied from (`since`), and the `diff` of two saves.
import { describe, expect, it } from 'vitest';
import { Model, diff, draw, loadKernel, loadModel, query, saveModel, undo } from '../kernel/core';
import type { ModelDocument } from '../kernel/core';
import { meshOf } from './half-edge/ModelTable';

const base = { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] } as const;
const copy = (d: ModelDocument): ModelDocument => JSON.parse(JSON.stringify(d));
const load = (d: ModelDocument): Model => {
    const loaded = loadModel(copy(d));
    if (!loaded.ok) throw new Error(loaded.error.message);
    return loaded.model;
};
const topOf = (model: Model): string => {
    const mesh = meshOf(model);
    return [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!.id;
};

async function box(): Promise<ModelDocument> {
    await loadKernel();
    const model = new Model();
    await draw.cuboid(model, { base, height: 3 });
    return copy(saveModel(model));
}

describe('a saved version, and what became of its ids since', () => {
    it('every save has a version of its own; a model never loaded says nothing since', async () => {
        const model = new Model();
        await loadKernel();
        await draw.cuboid(model, { base, height: 3 });
        const a = saveModel(model), b = saveModel(model);
        expect(typeof a.version).toBe('string');
        expect(a.version).not.toBe(b.version);
        expect(a.since).toBeUndefined();
    });

    it('a copy of a save says what became of its faces since that save, and diff reads it', async () => {
        const v0 = await box();
        const model = load(v0);
        const top = topOf(model);
        await draw.line(model, { points: [[1, 0, 3], [1, 1, 3]] });
        const v1 = copy(saveModel(model));
        expect(v1.since?.version).toBe(v0.version);
        const piece = query(model).faceIds().find((id) => !query(load(v0)).faceIds().includes(id))!;
        expect(v1.since?.became.faces).toContainEqual({ face: piece, kind: 'split', from: [top] });

        const lines = diff(v0, v1);
        expect(lines.faces).toContainEqual({ face: piece, kind: 'split', from: [top] });
        expect(lines.faces.some((l) => l.kind === 'made' || l.kind === 'removed')).toBe(false);
    });

    it('a copy of a copy still reads from the first version; diff of the two copies reads ids alone', async () => {
        const v0 = await box();
        const m1 = load(v0);
        const top = topOf(m1);
        await draw.line(m1, { points: [[1, 0, 3], [1, 1, 3]] });
        const v1 = copy(saveModel(m1));
        const m2 = load(v1);
        await draw.line(m2, { points: [[0.5, 0, 3], [0.5, 1, 3]] });
        const v2 = copy(saveModel(m2));
        expect(v2.since?.version).toBe(v0.version);
        const split = diff(v0, v2).faces.filter((l) => l.kind === 'split');
        expect(split).toHaveLength(2);
        expect(split.every((l) => l.from.length === 1 && l.from[0] === top)).toBe(true);
        // v2 does not say what became of v1's ids, so a new face is made.
        expect(diff(v1, v2).faces.filter((l) => l.kind === 'made')).toHaveLength(1);
    });

    it('a model undone to the save it was loaded from says nothing became of anything', async () => {
        const v0 = await box();
        const model = load(v0);
        await draw.line(model, { points: [[1, 0, 3], [1, 1, 3]] });
        expect(undo(model)).toBe(true);
        const v1 = copy(saveModel(model));
        expect(v1.since).toEqual({ version: v0.version, became: { faces: [], halfEdges: [], vertices: [], bodies: [] }, edits: [] });
        expect(diff(v0, v1)).toEqual({ faces: [], halfEdges: [], vertices: [], bodies: [] });
    });

    it('a save lists the edits since the version it was copied from, so a merge can run them again', async () => {
        const v0 = await box();
        const m1 = load(v0);
        await draw.line(m1, { points: [[1, 0, 3], [1, 1, 3]] });
        const v1 = copy(saveModel(m1));
        // The first id the edit drew is one the model holds and the version before does not.
        const firstId = v1.since!.edits![0].firstId!;
        expect(JSON.stringify(v1.mesh)).toContain(`"${firstId}"`);
        expect(JSON.stringify(v0.mesh)).not.toContain(`"${firstId}"`);
        expect(v1.since?.edits).toEqual([{ verb: 'draw.line', params: { points: [[1, 0, 3], [1, 1, 3]] }, firstId }]);
        const m2 = load(v1);
        expect(copy(saveModel(m2)).since?.edits).toEqual(v1.since?.edits);
        await draw.line(m2, { points: [[0.5, 0, 3], [0.5, 1, 3]] });
        await draw.line(m2, { points: [[0.25, 0, 3], [0.25, 1, 3]] });
        expect(undo(m2)).toBe(true);
        expect(copy(saveModel(m2)).since?.edits?.map((e) => (e.params as { points: number[][] }).points[0][0])).toEqual([1, 0.5]);
    });

    it('a since that is not a record is read as no since', async () => {
        const v0 = await box();
        const bad = { ...copy(v0), version: 'v-bad', since: { version: v0.version, became: { faces: 'nope' } } };
        const model = load(bad as unknown as ModelDocument);
        await draw.line(model, { points: [[1, 0, 3], [1, 1, 3]] });
        expect(saveModel(model).since?.version).toBe('v-bad');
    });
});
