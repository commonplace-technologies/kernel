/**
 * docs/kernel/BUILD_A_MODELER.md, run: every step the guide shows, through
 * the kernel package's own entry (`packages/kernel/src/kernel/index.ts`), in the order the
 * guide shows them. A change that breaks the guide's code breaks this.
 */
import { describe, expect, it } from 'vitest';
import {
    Model,
    draw,
    erase,
    loadKernel,
    loadModel,
    offset,
    planTransform,
    query,
    redo,
    saveModel,
    tessellate,
    transformEntities,
    undo,
    validate,
} from '../../../packages/kernel/src/kernel/index';
import { Matrix4 } from '../../../packages/kernel/src/kernel/math';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { kernelTessellation } from '../../../packages/kernel/src/core/kernelApi';

// The model as it stands: a save without its own version, which every
// save draws anew.
const state = (model: Model): string => JSON.stringify({ ...saveModel(model), version: undefined });

describe('docs/kernel/BUILD_A_MODELER.md', () => {
    it('draws, displays, picks, edits, undoes, saves and loads', async () => {
        // 1. Load once, then make a model, which carries its history.
        await loadKernel();
        const model = new Model();

        // 2. Run a verb.
        const box = await draw.cuboid(model, {
            base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
            height: 2.5,
        });
        expect(box.ok).toBe(true);
        expect(box.created.faces).toHaveLength(6);

        // 3. Display: triangles per face, polylines per edge, each with its id.
        const tess = tessellate(model);
        const frame = tess.frame({ curvature: false, faceDebug: false });
        expect(frame.faces).toHaveLength(6);
        expect(frame.edges).toHaveLength(12);
        for (const f of frame.faces) expect(f.positions.length).toBe(f.triangleVertexCount * 3);
        // A second frame with nothing changed re-emits nothing.
        expect(tess.frame({ curvature: false, faceDebug: false }).reemittedFaces).toHaveLength(0);

        // 4. Pick: a ray from the eye, in the model's frame.
        const q = query(model);
        const hit = q.pickFace([1, 1, 10], [0, 0, -1])!;
        expect(hit.point[2]).toBeCloseTo(2.5, 9);
        const roof = q.face(hit.faceId)!;
        expect(roof.flat).toBe(true);
        expect(roof.area).toBeCloseTo(12, 9);
        expect(q.neighborsOfFace(hit.faceId)).toHaveLength(4);

        // 5. Edit what was picked: push the roof up half a unit.
        const unpushed = state(model);
        const pushed = await offset(model, { mode: 'push', faceIds: [hit.faceId], distance: 0.5 });
        expect(pushed.ok).toBe(true);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(3, 9);
        // The pushed face keeps its id; what the push removed is listed.
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.faceId).toBe(hit.faceId);
        expect(pushed.removed.faces).not.toContain(hit.faceId);
        // The next frame re-emits only what the push changed.
        const after = tess.frame({ curvature: false, faceDebug: false });
        expect(after.reemittedFaces.length).toBeGreaterThan(0);
        expect(after.reemittedFaces.length).toBeLessThan(after.faces.length);

        // 6. A refusal changes nothing.
        const before = state(model);
        const refused = await offset(model, { mode: 'push', faceIds: ['no-such-face'], distance: 1 });
        expect(refused.ok).toBe(false);
        expect(typeof refused.error?.code).toBe('string');
        expect(state(model)).toBe(before);

        // 7. Undo and redo, one verb a step.
        expect(undo(model)).toBe(true);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(2.5, 9);
        // Exactly as before the step, ids included.
        expect(state(model)).toBe(unpushed);
        expect(redo(model)).toBe(true);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(3, 9);

        // 8. Save and load: the ids a host holds survive.
        const text = JSON.stringify(saveModel(model));
        const loaded = loadModel(JSON.parse(text));
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(query(loaded.model).face(hit.faceId)).not.toBeNull();
        expect(validate(loaded.model, { expectClosed: true }).ok).toBe(true);
    });

    it('drags what was picked: a plan every pointer move, one step on release (step 5, TRANSFORM.md)', async () => {
        await loadKernel();
        const model = new Model();
        await draw.cuboid(model, {
            base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
            height: 2.5,
        });
        const q = query(model);
        const hit = q.pickFace([1, 1, 10], [0, 0, -1])!;
        const start = state(model);

        const drag = { entityIds: [hit.faceId], matrix: new Matrix4().makeTranslation(0, 0, 0.25) };
        const plan = planTransform(model, drag);
        if (!('preview' in plan)) throw new Error(plan.message);
        expect(state(model)).toBe(start);
        const preview = kernelTessellation(plan.preview)!.frame({ curvature: false, faceDebug: false });
        expect(preview.faces).toHaveLength(6);
        expect(kernelQuery(plan.preview)!.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(2.75, 9);

        const done = await transformEntities(model, drag);
        expect(done.ok).toBe(true);
        expect(done.removed).toEqual(plan.removed);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(2.75, 9);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.faceId).toBe(hit.faceId);
        expect(validate(model, { expectClosed: true }).ok).toBe(true);
        expect(undo(model)).toBe(true);
        expect(state(model)).toBe(start);
    });

    it('erases what was picked: one undo step, naming what it removed (step 5, ERASE.md)', async () => {
        const model = new Model();
        await draw.cuboid(model, {
            base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
            height: 2.5,
        });
        const hit = query(model).pickFace([1, 1, 10], [0, 0, -1])!;
        const start = state(model);

        const erased = await erase(model, { entityIds: [hit.faceId] });
        expect(erased.ok).toBe(true);
        expect(erased.removed.faces).toEqual([hit.faceId]);
        expect(query(model).counts().faceCount).toBe(5);
        expect(undo(model)).toBe(true);
        expect(state(model)).toBe(start);
    });
});
