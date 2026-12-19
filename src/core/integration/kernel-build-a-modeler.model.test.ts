/**
 * The walk-through of docs/kernel/BUILD_A_MODELER.md (its own test is
 * `kernel-build-a-modeler.test.ts`) in the words of the model behind a
 * handle (slices M2 and M3): the host holds a `Model`, the verbs take it as
 * their subject, and `undo(model)` and `redo(model)` walk its history. The
 * guide moves onto these words when they are reviewed; until then this
 * keeps them working end to end.
 */
import { describe, expect, it } from 'vitest';
import {
    Model, draw, kernelQuery, kernelTessellation, loadKernel, loadMesh, offset, redo, saveMesh, undo, validate,
} from '../../kernel/index';

describe('the build-a-modeler walk-through on a Model', () => {
    it('draws, displays, picks, edits, undoes, saves and loads', async () => {
        // 1. Load once, then make a model, which carries its history.
        await loadKernel();
        const model = new Model();

        // 2. Run a verb.
        const box = await draw.cuboid(model, {
            base: { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
            height: 2.5,
        });
        expect(box.ok).toBe(true);
        expect(box.created.faces).toHaveLength(6);

        // 3. Display: triangles per face, polylines per edge, each with its id.
        const tess = kernelTessellation(model);
        const frame = tess.frame({ curvature: false, faceDebug: false });
        expect(frame.faces).toHaveLength(6);
        expect(frame.edges).toHaveLength(12);
        for (const f of frame.faces) expect(f.positions.length).toBe(f.triangleVertexCount * 3);
        // A second frame with nothing changed re-emits nothing.
        expect(tess.frame({ curvature: false, faceDebug: false }).reemittedFaces).toHaveLength(0);

        // 4. Pick: a ray from the eye, in the model's frame.
        const q = kernelQuery(model);
        const hit = q.pickFace([1, 1, 10], [0, 0, -1])!;
        expect(hit.point[2]).toBeCloseTo(2.5, 9);
        const roof = q.face(hit.faceId)!;
        expect(roof.flat).toBe(true);
        expect(roof.area).toBeCloseTo(12, 9);
        expect(q.neighborsOfFace(hit.faceId)).toHaveLength(4);

        // 5. Edit what was picked: push the roof up half a unit.
        const unpushed = JSON.stringify(saveMesh(model));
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
        const before = JSON.stringify(saveMesh(model));
        const refused = await offset(model, { mode: 'push', faceIds: ['no-such-face'], distance: 1 });
        expect(refused.ok).toBe(false);
        expect(typeof refused.error?.code).toBe('string');
        expect(JSON.stringify(saveMesh(model))).toBe(before);

        // 7. Undo and redo, one verb a step.
        expect(undo(model)).toBe(true);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(2.5, 9);
        // Exactly as before the step, ids included.
        expect(JSON.stringify(saveMesh(model))).toBe(unpushed);
        expect(redo(model)).toBe(true);
        expect(q.pickFace([1, 1, 10], [0, 0, -1])!.point[2]).toBeCloseTo(3, 9);

        // 8. Save and load: the ids a host holds survive.
        const text = JSON.stringify(saveMesh(model));
        const loaded = loadMesh(JSON.parse(text));
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(kernelQuery(loaded.mesh).face(hit.faceId)).not.toBeNull();
        expect(validate(loaded.mesh, { expectClosed: true }).ok).toBe(true);
    });});
