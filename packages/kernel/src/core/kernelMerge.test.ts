// The public three-way merge: the colleague's edits run again first, else
// record by record, with conflicts by region, picks, and the saved record.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, offset, query, reconcile, saveModel } from '../kernel/experimental';
import type { MeshDocument } from '../kernel/experimental';
import { meshOf } from './half-edge/ModelTable';

const base = { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] } as const;
const copy = <T>(d: T): T => JSON.parse(JSON.stringify(d));
type At = (p: { x: number; y: number; z: number }) => boolean;
type Edit = (m: Model) => Promise<unknown>;

const faceWhere = (m: Model, test: At): string => {
    const mesh = meshOf(m);
    return [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => test(v.position)))!.id;
};
const push = (test: At, distance: number): Edit => async (m) => {
    expect((await offset(m, { mode: 'push', faceIds: [faceWhere(m, test)], distance })).ok).toBe(true);
};
const line = (x: number, z: number): Edit => async (m) => {
    expect((await draw.line(m, { points: [[x, 0, z], [x, 1, z]] })).ok).toBe(true);
};
const top: At = (p) => Math.abs(p.z - 3) < 1e-9;
const sideX: At = (p) => Math.abs(p.x - 2) < 1e-9;

async function copies(a: Edit, b: Edit): Promise<[MeshDocument, MeshDocument, MeshDocument]> {
    await loadKernel();
    const box = new Model();
    await draw.cuboid(box, { base, height: 3 });
    const v0 = copy(saveModel(box));
    const out: MeshDocument[] = [];
    for (const edit of [a, b]) {
        const loaded = loadModel(copy(v0));
        if (!loaded.ok) throw new Error(loaded.error.message);
        await edit(loaded.model);
        out.push(copy(saveModel(loaded.model)));
    }
    return [v0, out[0], out[1]];
}

const volume = (m: Model) => query(m).massProperties()!.volume;

describe('reconcile: one model from two copies edited apart', () => {
    it('runs the colleague\'s edits again on the owner\'s copy, and its saves say so', async () => {
        const [v0, ours, theirs] = await copies(push(top, 1), push(sideX, 1));
        const r = await reconcile(v0, ours, theirs);
        if (!r.ok) throw new Error(JSON.stringify(r.conflicts));
        expect(volume(r.model)).toBeCloseTo(12, 9); // 3 × 1 × 4: both pushes
        expect(r.ran.map((e) => e.verb)).toEqual(['offset']);
        const saved = saveModel(r.model);
        expect(saved.since?.version).toBe(ours.version);
        expect(saved.merged).toMatchObject({ base: v0.version, ours: ours.version, theirs: theirs.version, picked: [], ran: r.ran });
        expect(typeof saved.merged!.by).toBe('string');
        expect(Number.isNaN(Date.parse(saved.merged!.at))).toBe(false);
        // The record goes on through a load and a later edit.
        const again = loadModel(copy(saved));
        if (!again.ok) throw new Error(again.error.message);
        await line(1, 4)(again.model);
        expect(saveModel(again.model).merged).toEqual(saved.merged);
    });

    it('record by record: a conflict region, a side picked there, and the pick kept in the save', async () => {
        const [v0, ours, theirs] = await copies(push(top, 1), push(sideX, 1));
        const first = await reconcile(v0, ours, theirs, { rerun: false });
        expect(first.ok).toBe(false);
        expect(first.regions).toHaveLength(1);
        expect(first.conflicts.every((c) => c.kind === 'changed-both' && c.field === 'position')).toBe(true);
        const picked = await reconcile(v0, ours, theirs, { picks: [{ region: first.regions[0], side: 'ours' }] });
        if (!picked.ok) throw new Error(JSON.stringify(picked.conflicts));
        expect(volume(picked.model)).toBeCloseTo(8, 9); // the owner's top push; the side left where it was
        expect(picked.picked.map((c) => c.side)).toEqual(['ours', 'ours']);
        const saved = saveModel(picked.model);
        expect(saved.merged!.picked).toEqual(picked.picked);
        for (const c of saved.merged!.picked) expect(c.theirs).not.toEqual(c.ours); // the version not taken
    });

    it('copies whose edits do not meet merge as they are', async () => {
        const [v0, ours, theirs] = await copies(line(1, 3), line(1, 0));
        const r = await reconcile(v0, ours, theirs, { rerun: false });
        if (!r.ok) throw new Error(JSON.stringify(r.conflicts));
        expect(meshOf(r.model).faces.size).toBe(8);
        expect(r.picked).toEqual([]);
    });
});
