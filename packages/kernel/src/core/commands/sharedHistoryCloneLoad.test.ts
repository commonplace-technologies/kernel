// One undo list across models made by `clone` and `loadModel`, and each
// model's saves still say what became of its own ids since its version.
import { describe, expect, it } from 'vitest';
import { MeshHistory, Model, diff, draw, loadKernel, loadModel, offset, query, redo, saveModel, undo } from '../../kernel/experimental';

type P = [number, number, number];
const square = (x: number): P[] => [[x, 0, 0], [x + 2, 0, 0], [x + 2, 2, 0], [x, 2, 0]];

async function box(model: Model, x: number) {
    await draw.cuboid(model, { base: { kind: 'rectangle', corners: square(x) }, height: 1 });
}
const faces = (m: Model) => query(m).faceIds().length;
const top = (m: Model) => query(m).faceIds().find((f) => query(m).face(f)!.outline.every((v) => query(m).position(v)[2] === 1))!;

describe('a history shared through clone and loadModel', () => {
    it('clone({ history }) joins the history; undo takes back the newest step, whichever model it changed', async () => {
        await loadKernel();
        const history = new MeshHistory();
        const a = new Model({ history });
        await box(a, 0);
        const b = a.clone({ history });
        await offset(b, { mode: 'push', faceIds: [top(b)], distance: 1 });
        await box(a, 5);
        expect([faces(a), faces(b)]).toEqual([12, 6]);
        expect(undo(b)).toBe(true); // a's second box, the newest step
        expect([faces(a), faces(b)]).toEqual([6, 6]);
        expect(undo(a)).toBe(true); // b's push
        expect(query(b).bounds()!.max[2]).toBeCloseTo(1, 9);
        expect(redo(a)).toBe(true);
        expect(query(b).bounds()!.max[2]).toBeCloseTo(2, 9);
    });

    it('clone() still has a history of its own', async () => {
        await loadKernel();
        const a = new Model();
        await box(a, 0);
        const b = a.clone();
        await box(b, 5);
        expect(undo(a)).toBe(true);
        expect(undo(a)).toBe(false);
        expect(faces(b)).toBe(12);
    });

    it('loadModel(document, { history }) joins it, and each model saves its own record', async () => {
        await loadKernel();
        const first = new Model();
        await box(first, 0);
        const savedA = saveModel(first);
        const savedB = saveModel(first);
        const history = new MeshHistory();
        const loadedA = loadModel(savedA, { history });
        const loadedB = loadModel(savedB, { history });
        if (!loadedA.ok || !loadedB.ok) throw new Error('not loaded');
        const a = loadedA.model;
        const b = loadedB.model;
        await offset(a, { mode: 'push', faceIds: [top(a)], distance: 1 });
        await box(b, 5);
        // b's save says only what became of b's ids: the new box, not a's push.
        const nextB = saveModel(b);
        expect(nextB.since?.version).toBe(savedB.version);
        expect(nextB.since?.edits?.map((e) => e.verb)).toEqual(['draw.cuboid']);
        const nextA = saveModel(a);
        expect(nextA.since?.edits?.map((e) => e.verb)).toEqual(['offset']);
        expect(diff(savedA, nextA).faces.filter((l) => l.kind === 'made')).toHaveLength(0);
        // One undo list across both.
        expect(undo(a)).toBe(true);
        expect(faces(b)).toBe(6);
        expect(undo(b)).toBe(true);
        expect(query(a).bounds()!.max[2]).toBeCloseTo(1, 9);
        expect(saveModel(a).since?.edits).toEqual([]);
    });
});
