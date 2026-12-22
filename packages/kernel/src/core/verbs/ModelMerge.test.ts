// The record-by-record three-way merge (tier 1): the six cases of the
// design note's probe, from one saved box edited apart two ways.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, offset, query, saveModel } from '../../kernel/experimental';
import type { MeshDocument } from '../../kernel/experimental';
import { meshOf } from '../half-edge/ModelTable';
import { mergeSavedModels, type ModelMerge } from './ModelMerge';

const base = { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] } as const;
const copy = <T>(d: T): T => JSON.parse(JSON.stringify(d));
type Edit = (m: Model) => Promise<unknown>;

const faceWhere = (m: Model, test: (p: { x: number; y: number; z: number }) => boolean): string => {
    const mesh = meshOf(m);
    return [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => test(v.position)))!.id;
};
const push = (test: (p: { x: number; y: number; z: number }) => boolean, distance: number): Edit => async (m) => {
    const r = await offset(m, { mode: 'push', faceIds: [faceWhere(m, test)], distance });
    expect(r.ok).toBe(true);
};
const line = (x: number, z: number): Edit => async (m) => {
    const r = await draw.line(m, { points: [[x, 0, z], [x, 1, z]] });
    expect(r.ok).toBe(true);
};
const top = (p: { z: number }) => Math.abs(p.z - 3) < 1e-9;
const bottom = (p: { z: number }) => Math.abs(p.z) < 1e-9;
const sideX = (p: { x: number }) => Math.abs(p.x - 2) < 1e-9;

async function sidesOf(a: Edit, b: Edit): Promise<{ v0: MeshDocument; sides: MeshDocument[] }> {
    await loadKernel();
    const box = new Model();
    await draw.cuboid(box, { base, height: 3 });
    const v0 = copy(saveModel(box));
    const sides: MeshDocument[] = [];
    for (const edit of [a, b]) {
        const loaded = loadModel(copy(v0));
        if (!loaded.ok) throw new Error(loaded.error.message);
        await edit(loaded.model);
        sides.push(copy(saveModel(loaded.model)));
    }
    return { v0, sides };
}

async function mergeOf(a: Edit, b: Edit): Promise<{ merge: ModelMerge; v0: MeshDocument }> {
    const { v0, sides } = await sidesOf(a, b);
    return { merge: mergeSavedModels(v0, sides[0], sides[1]), v0 };
}

/** Every id in a saved model, in every collection. */
const idsIn = (d: MeshDocument): string[] => Object.values(d.mesh as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v.map((r) => (r as { id?: unknown }).id).filter((id): id is string => typeof id === 'string') : []));

function volumeOf(merge: ModelMerge): number {
    expect(merge.conflicts).toEqual([]);
    const loaded = loadModel({ format: 'commonplace-kernel-mesh', formatVersion: '2026-05-06', mesh: merge.mesh } as never);
    if (!loaded.ok) throw new Error(loaded.error.message);
    return query(loaded.model).massProperties()!.volume;
}

describe('merging two copies of one save, record by record', () => {
    it('top pushed up on one side, bottom pushed out on the other: both kept', async () => {
        const { merge } = await mergeOf(push(top, 1), push(bottom, 1));
        expect(volumeOf(merge)).toBeCloseTo(10, 9);
    });

    it('a line on the top and a line on the bottom: both kept, eight faces', async () => {
        const { merge } = await mergeOf(line(1, 3), line(1, 0));
        expect(volumeOf(merge)).toBeCloseTo(6, 9);
        expect((merge.mesh!.faces as unknown[]).length).toBe(8);
        expect(merge.renamed.size).toBe(0);
    });

    it('a line on the top, and the side it ends on pushed out: both kept', async () => {
        const { merge } = await mergeOf(line(1, 3), push(sideX, 1));
        expect(volumeOf(merge)).toBeCloseTo(9, 9);
    });

    it('top pushed up and a side pushed out move the same corners: a conflict, with both positions', async () => {
        const { merge } = await mergeOf(push(top, 1), push(sideX, 1));
        expect(merge.mesh).toBeNull();
        const corners = merge.conflicts.filter((c) => c.kind === 'changed-both' && c.collection === 'vertices' && c.field === 'position');
        expect(corners).toHaveLength(2);
        for (const c of corners) expect(c.ours).not.toEqual(c.theirs);
        // Both corners lie on one edge of the box: one region, the faces
        // around that edge, to pick a side for once.
        expect(merge.regions).toHaveLength(1);
        const region = merge.regions[0];
        expect(region.faces).toHaveLength(4);
        for (const c of corners) expect(region.conflicts).toContain(merge.conflicts.indexOf(c));
    });

    it('a side picked for the region: that side\'s edits there are kept whole, and the pick is recorded', async () => {
        const { v0, sides } = await sidesOf(push(top, 1), push(sideX, 1));
        const { regions } = mergeSavedModels(v0, sides[0], sides[1]);
        const ours = mergeSavedModels(v0, sides[0], sides[1], [{ faces: regions[0].faces, side: 'ours' }]);
        expect(volumeOf(ours)).toBeCloseTo(8, 9); // the top pushed up, the side left where it was
        expect(ours.picked.map((c) => c.side)).toEqual(['ours', 'ours']);
        for (const c of ours.picked) expect(c.theirs).not.toEqual(c.ours); // the version not taken is kept in the record
        const theirs = mergeSavedModels(v0, sides[0], sides[1], [{ faces: regions[0].faces, side: 'theirs' }]);
        expect(volumeOf(theirs)).toBeCloseTo(9, 9); // the side pushed out, the top left where it was
        expect(theirs.picked.map((c) => c.side)).toEqual(['theirs', 'theirs']);
    });

    it('two lines across one top: the top was cut on both sides', async () => {
        const { merge, v0 } = await mergeOf(line(1, 3), line(0.5, 3));
        expect(merge.mesh).toBeNull();
        const edited = merge.conflicts.filter((c) => c.kind === 'edited-both');
        expect(edited).toHaveLength(1);
        const topId = (v0.mesh.faces as { id: string }[]).find((f) => f.id === edited[0].id);
        expect(topId).toBeDefined();
        // Every conflict with a place is in a region, and the top's is in one with the top.
        const placed = merge.conflicts.map((c, i) => [c, i] as const).filter(([c]) => c.id !== undefined).map(([, i]) => i);
        expect(merge.regions.flatMap((r) => r.conflicts).sort()).toEqual(placed.sort());
        expect(merge.regions.some((r) => r.faces.includes(edited[0].id!) && r.conflicts.includes(merge.conflicts.indexOf(edited[0])))).toBe(true);
    });

    it('top lowered on one side, a line drawn across it on the other: the line\'s corners are off the lowered top', async () => {
        // The records merge, and the validator would take the ridge they
        // make; the carrier check does not.
        const { merge } = await mergeOf(push(top, -0.5), line(1, 3));
        expect(merge.mesh).toBeNull();
        expect(merge.conflicts.some((c) => c.kind === 'off-carrier')).toBe(true);
        expect(merge.conflicts.every((c) => c.kind === 'off-carrier')).toBe(true);
    });

    it('ids two sessions drew from one tag are renamed on their side, and the merge says so', async () => {
        const { v0, sides } = await sidesOf(line(1, 3), line(1, 0));
        const old = new Set(idsIn(v0));
        const ourNew = [...new Set(idsIn(sides[0]))].filter((id) => !old.has(id));
        const theirNew = [...new Set(idsIn(sides[1]))].filter((id) => !old.has(id));
        // Their side drew the same ids ours did, for other records.
        expect(theirNew).toHaveLength(ourNew.length);
        const swap = new Map(theirNew.map((id, i) => [id, ourNew[i]] as const));
        let text = JSON.stringify(sides[1]);
        for (const [from, to] of swap) text = text.split(`"${from}"`).join(`"${to}"`);
        const theirs = JSON.parse(text) as MeshDocument;
        const merge = mergeSavedModels(v0, sides[0], theirs);
        expect(merge.renamed.size).toBeGreaterThan(0);
        expect(volumeOf(merge)).toBeCloseTo(6, 9);
        expect((merge.mesh!.faces as unknown[]).length).toBe(8);
    });

    it('says what became of the base on each side', async () => {
        const { merge } = await mergeOf(line(1, 3), line(1, 0));
        expect(merge.ours.faces.filter((l) => l.kind === 'split')).toHaveLength(1);
        expect(merge.theirs.faces.filter((l) => l.kind === 'split')).toHaveLength(1);
    });
});
