// The model carries its history (plan: the model behind a handle, slice
// M3): a verb takes the model as its subject, `undo(model)` and
// `redo(model)` walk its steps, and `cameraId` says which saved camera a
// drawn entity was drawn from.
import { describe, expect, it } from 'vitest';
import { MeshHistory, Model, draw, loadKernel, redo, undo } from '../../kernel/index';
import { meshOf } from '../half-edge/ModelTable';
import { kernelQuery } from '../half-edge/KernelQuery';
import { meshVerbContext } from '../kernelApi';

const base = { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] } as const;
const faces = (model: Model): number => kernelQuery(model).counts().faceCount;

describe('a model\'s history', () => {
    it('undoes and redoes the verbs run on the model', async () => {
        await loadKernel();
        const model = new Model();
        expect(undo(model)).toBe(false);
        expect((await draw.cuboid(model, { base, height: 2 })).ok).toBe(true);
        expect(faces(model)).toBe(6);
        expect(undo(model)).toBe(true);
        expect(faces(model)).toBe(0);
        expect(undo(model)).toBe(false);
        expect(redo(model)).toBe(true);
        expect(faces(model)).toBe(6);
        expect(redo(model)).toBe(false);
    });

    it('keeps nothing from a dry run', async () => {
        await loadKernel();
        const model = new Model();
        const dry = await draw.cuboid(model, { base, height: 2 }, { dryRun: true });
        expect(dry.ok).toBe(true);
        expect(faces(model)).toBe(0);
        expect(undo(model)).toBe(false);
    });

    it('is the history an edit context made from the model commits through', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(meshVerbContext(model), { base, height: 2 });
        expect(undo(model)).toBe(true);
        expect(faces(model)).toBe(0);
    });

    it('is shared by models given one history, newest step first', async () => {
        await loadKernel();
        const history = new MeshHistory();
        const a = new Model({ history });
        const b = new Model({ history });
        await draw.cuboid(a, { base, height: 2 });
        await draw.cuboid(b, { base, height: 1 });
        expect(history.undoCount()).toBe(2);
        expect(undo(a)).toBe(true); // the newest step, which changed b
        expect([faces(a), faces(b)]).toEqual([6, 0]);
        expect(undo(b)).toBe(true);
        expect([faces(a), faces(b)]).toEqual([0, 0]);
    });

    it('is not shared with a clone', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, { base, height: 2 });
        const copy = model.clone();
        expect(undo(copy)).toBe(false);
        expect(faces(copy)).toBe(6);
    });

    it('records the camera a line was drawn from', async () => {
        await loadKernel();
        const model = new Model();
        const drawn = await draw.line(model, { points: [[0, 0, 0], [1, 0, 0]] }, { cameraId: 'plan-view' });
        expect(drawn.ok).toBe(true);
        const cameras = [...meshOf(model).halfEdges.values()].map((h) => h.lineage?.authoringCamera);
        expect(cameras.length).toBeGreaterThan(0);
        expect(new Set(cameras)).toEqual(new Set(['plan-view']));

        const plain = new Model();
        await draw.line(plain, { points: [[0, 0, 0], [1, 0, 0]] });
        expect(new Set([...meshOf(plain).halfEdges.values()].map((h) => h.lineage?.authoringCamera))).toEqual(new Set(['world']));
    });
});
