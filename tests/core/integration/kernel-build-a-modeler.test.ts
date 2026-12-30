/**
 * docs/kernel/BUILD_A_MODELER.md, run: every step the guide shows, through
 * the kernel package's own entry (`packages/kernel/src/kernel/index.ts`), in the order the
 * guide shows them. A change that breaks the guide's code breaks this.
 */
import { describe, expect, it } from 'vitest';
import {
    MeshHistory,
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

    it('several models share one undo list (step 6)', async () => {
        const history = new MeshHistory();
        const walls = new Model({ history });
        await draw.rectangle(walls, { corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] });
        const roof = walls.clone({ history });
        const loaded = loadModel(saveModel(walls), { history });
        expect(loaded.ok).toBe(true);
        const site = loaded.ok ? loaded.model : walls;

        await draw.rectangle(roof, { corners: [[0, 5, 0], [1, 5, 0], [1, 6, 0], [0, 6, 0]] });
        await draw.rectangle(site, { corners: [[0, 9, 0], [1, 9, 0], [1, 10, 0], [0, 10, 0]] });
        expect(query(site).counts().faceCount).toBe(2);
        // The last step was on the site: undo through any of them takes it back.
        expect(undo(walls)).toBe(true);
        expect(query(site).counts().faceCount).toBe(1);
        expect(query(roof).counts().faceCount).toBe(2);
        expect(undo(walls)).toBe(true);
        expect(query(roof).counts().faceCount).toBe(1);
        // Each model's save records its own changes only: a step on the
        // walls is not a change to the site loaded from them.
        await draw.rectangle(walls, { corners: [[0, 20, 0], [1, 20, 0], [1, 21, 0], [0, 21, 0]] });
        const made = await draw.rectangle(site, { corners: [[0, 30, 0], [1, 30, 0], [1, 31, 0], [0, 31, 0]] });
        expect(saveModel(site).since?.became.faces.map((f) => f.face)).toEqual(made.created.faces);
    });

    it('raises walls from a plan and cuts a door (addendum: architectural modelers)', async () => {
        await loadKernel();
        const model = new Model();
        const plan = await draw.rectangle(model, { corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]] });
        const inset = await offset(model, { mode: 'inset', faceIds: [plan.created.faces[0]], distance: 0.3 });
        expect(inset.ok).toBe(true);
        const floor = query(model).pickFace([3, 2, 10], [0, 0, -1])!.faceId;
        const border = query(model).faceIds().filter((id) => id !== floor);
        expect(border).toHaveLength(4);
        const walls = await offset(model, { mode: 'wall', faceIds: border, distance: 3 });
        expect(walls.ok).toBe(true);
        // Closed walls, (6 × 4 − 5.4 × 3.4) × 3, and the floor still there.
        const shells = () => query(model).massProperties()!.shells!;
        expect(shells()[0].closed).toBe(true);
        expect(shells()[0].volume!).toBeCloseTo(16.92, 9);
        expect(query(model).face(floor)).not.toBeNull();

        await draw.rectangle(model, { corners: [[2, 0, 0], [3, 0, 0], [3, 0, 2.1], [2, 0, 2.1]] });
        const door = query(model).pickFace([2.5, -5, 1], [0, 1, 0])!.faceId;
        const cut = await offset(model, { mode: 'push', faceIds: [door], distance: -0.3 });
        expect(cut.ok).toBe(true);
        expect(shells()[0].closed).toBe(true);
        expect(shells()[0].volume!).toBeCloseTo(16.92 - 0.63, 9);
        expect(validate(model).problems).toEqual([]);
    });
});
