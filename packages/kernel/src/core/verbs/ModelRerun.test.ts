// Running one copy's recorded edits again on the other copy (tier 2):
// the cases the record merge cannot keep, and the oracle that, where it
// can, both give the same model.
import { describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, offset, query, redo, saveModel, undo } from '../../kernel/experimental';
import type { ModelDocument } from '../../kernel/experimental';
import { meshOf } from '../half-edge/ModelTable';
import { mergeSavedModels } from './ModelMerge';
import { rerunSavedModels } from './ModelRerun';
import type { SavedMeshForm } from './ModelDiff';

const base = { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] } as const;
const copy = <T>(d: T): T => JSON.parse(JSON.stringify(d));
type P = { x: number; y: number; z: number };
type Edit = (m: Model) => Promise<unknown>;

const faceWhere = (m: Model, test: (p: P) => boolean): string => {
    const mesh = meshOf(m);
    return [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => test(v.position)))!.id;
};
const push = (test: (p: P) => boolean, distance: number): Edit => async (m) => {
    expect((await offset(m, { mode: 'push', faceIds: [faceWhere(m, test)], distance })).ok).toBe(true);
};
const line = (x: number, z: number): Edit => async (m) => {
    expect((await draw.line(m, { points: [[x, 0, z], [x, 1, z]] })).ok).toBe(true);
};
const both = (...edits: Edit[]): Edit => async (m) => { for (const e of edits) await e(m); };
const top = (p: P) => Math.abs(p.z - 3) < 1e-9;
const bottom = (p: P) => Math.abs(p.z) < 1e-9;

async function sides(a: Edit, b: Edit): Promise<[ModelDocument, ModelDocument, ModelDocument]> {
    await loadKernel();
    const box = new Model();
    await draw.cuboid(box, { base, height: 3 });
    const v0 = copy(saveModel(box));
    const out: ModelDocument[] = [];
    for (const edit of [a, b]) {
        const l = loadModel(copy(v0));
        if (!l.ok) throw new Error(l.error.message);
        await edit(l.model);
        out.push(copy(saveModel(l.model)));
    }
    return [v0, out[0], out[1]];
}

function modelOf(mesh: SavedMeshForm | null): Model {
    expect(mesh).not.toBeNull();
    const l = loadModel({ format: 'commonplace-kernel-mesh', formatVersion: '2026-05-06', mesh } as never);
    if (!l.ok) throw new Error(l.error.message);
    return l.model;
}

describe('running your edits again on my copy', () => {
    it('a line drawn on a top the other side lowered follows the top down', async () => {
        const [v0, mine, yours] = await sides(push(top, -0.5), line(1, 3));
        expect(mergeSavedModels(v0, mine, yours).mesh).toBeNull();
        const rerun = await rerunSavedModels(v0, mine, yours);
        expect(rerun.failure).toBeNull();
        expect(rerun.conflicts).toEqual([]);
        expect(rerun.ran[0].params).toEqual({ points: [[1, 0, 2.5], [1, 1, 2.5]] });
        const m = modelOf(rerun.mesh);
        expect(query(m).counts().faceCount).toBe(7);
        expect(query(m).massProperties()!.volume).toBeCloseTo(5, 9);
    });

    it('two lines across one top: both stand', async () => {
        const [v0, mine, yours] = await sides(line(1, 3), line(0.5, 3));
        const rerun = await rerunSavedModels(v0, mine, yours);
        expect(rerun.failure).toBeNull();
        const m = modelOf(rerun.mesh);
        expect(query(m).counts().faceCount).toBe(8);
        expect(query(m).massProperties()!.volume).toBeCloseTo(6, 9);
    });

    it('an edit on a face an earlier edit of yours made finds that face\'s counterpart', async () => {
        const piece = (p: P) => Math.abs(p.z - 3) < 1e-9 && p.x > 1 - 1e-9;
        const [v0, mine, yours] = await sides(line(0.5, 0), both(line(1, 3), push(piece, 1)));
        const rerun = await rerunSavedModels(v0, mine, yours);
        expect(rerun.failure).toBeNull();
        expect(rerun.conflicts).toEqual([]);
        expect(query(modelOf(rerun.mesh)).massProperties()!.volume).toBeCloseTo(7, 9);
    });

    it('where the record merge keeps both, running again gives the same model', async () => {
        for (const [a, b] of [[push(top, 1), push(bottom, 1)], [line(1, 3), line(1, 0)]] as [Edit, Edit][]) {
            const [v0, mine, yours] = await sides(a, b);
            const merged = modelOf(mergeSavedModels(v0, mine, yours).mesh);
            const again = await rerunSavedModels(v0, mine, yours);
            expect({ failure: again.failure, at: again.at, refusal: again.refusal, conflicts: again.conflicts }).toEqual({ failure: null, at: undefined, refusal: undefined, conflicts: [] });
            const rerun = modelOf(again.mesh);
            expect(query(rerun).counts()).toEqual(query(merged).counts());
            expect(query(rerun).massProperties()!.volume).toBeCloseTo(query(merged).massProperties()!.volume, 9);
        }
    });

    describe('ids drawn between two edits do not stop them running again', () => {
        const piece = (p: P) => Math.abs(p.z - 3) < 1e-9 && p.x > 1 - 1e-9;
        const undone: Edit = async (m) => { await line(0.25, 3)(m); undo(m); };
        const putBack: Edit = async (m) => { undo(m); redo(m); };
        const otherModel: Edit = async () => { await draw.cuboid(new Model(), { base, height: 1 }); };
        for (const [name, yourEdits] of [
            ['an edit undone between them', both(line(1, 3), undone, push(piece, 1))],
            ['an edit undone before the first', both(undone, line(1, 3), push(piece, 1))],
            ['an edit undone and put back', both(line(1, 3), undone, putBack, push(piece, 1))],
            ['another model edited between them', both(line(1, 3), otherModel, push(piece, 1))],
        ] as [string, Edit][]) {
            it(name, async () => {
                const [v0, mine, yours] = await sides(line(0.5, 0), yourEdits);
                expect(yours.since!.edits!.map((e) => e.verb)).toEqual(['draw.line', 'offset']);
                const rerun = await rerunSavedModels(v0, mine, yours);
                expect({ failure: rerun.failure, conflicts: rerun.conflicts }).toEqual({ failure: null, conflicts: [] });
                expect(query(modelOf(rerun.mesh)).massProperties()!.volume).toBeCloseTo(7, 9);
            });
        }
    });

    it('a copy saved before edits said their first id runs again when it drew its ids in a row', async () => {
        const [v0, mine, yours] = await sides(line(0.5, 0), both(line(1, 3), line(1.5, 3)));
        const before = { ...yours, since: { ...yours.since!, edits: yours.since!.edits!.map(({ verb, params }) => ({ verb, params })) } };
        const rerun = await rerunSavedModels(v0, mine, before);
        expect(rerun.failure).toBeNull();
        expect(query(modelOf(rerun.mesh)).counts().faceCount).toBe(9);
    });

    it('the edits as they ran say the first id each drew on the other copy', async () => {
        const [v0, mine, yours] = await sides(line(0.5, 0), line(1, 3));
        const rerun = await rerunSavedModels(v0, mine, yours);
        const ids = new Set((rerun.mesh!.halfEdges as { id: string }[]).concat(rerun.mesh!.vertices as { id: string }[], rerun.mesh!.faces as { id: string }[]).map((r) => r.id));
        expect(rerun.ran[0].firstId).not.toBe(yours.since!.edits![0].firstId);
        expect(ids.has(rerun.ran[0].firstId!)).toBe(true);
    });

    it('a copy that does not record its edits cannot be run again', async () => {
        const [v0, mine, yours] = await sides(line(1, 3), line(0.5, 3));
        const { since: _since, ...bare } = yours;
        expect((await rerunSavedModels(v0, mine, bare as ModelDocument)).failure).toBe('no-edits');
    });
});
