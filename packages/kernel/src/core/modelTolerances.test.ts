// Each model keeps its own tolerances (deep-dive item S7, first slice;
// John, 2026-12-31: "tolerance should sit at the model, not the
// application"). Before, a load put a document's tolerances in force for
// the whole process, so the last model loaded set the weld for every model.
import { afterEach, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, query, saveModel, toleranceContext, undo, redo, configureTolerances, KERNEL_TOLERANCES, toleranceSettings, unite } from '../kernel/index';
import type { MeshTolerances, ModelDocument } from '../kernel/index';

afterEach(() => {
    toleranceContext.resetLinear();
    configureTolerances(KERNEL_TOLERANCES);
});

/** An empty model saved under `tolerances`, loaded back. */
function modelUnder(tolerances: MeshTolerances): Model {
    const doc = saveModel(new Model()) as ModelDocument & { tolerances: MeshTolerances };
    const loaded = loadModel(JSON.parse(JSON.stringify({ ...doc, tolerances })));
    if (!loaded.ok) throw new Error(loaded.error.message);
    return loaded.model;
}

const coarse: MeshTolerances = { weld: 1e-3, linearRatio: 1e-3, planarityRatio: 1e-3 };
const fine: MeshTolerances = { weld: 1e-7, linearRatio: 1e-6, planarityRatio: 1e-6 };

/** Draw an L whose second leg starts `gap` from where the first ends. */
async function drawL(model: Model, gap: number, leg: 1 | 2): Promise<void> {
    const r = leg === 1
        ? await draw.line(model, { points: [[0, 0, 0], [1, 0, 0]] })
        : await draw.line(model, { points: [[1 + gap, 0, 0], [1 + gap, 1, 0]] });
    expect(r.ok).toBe(true);
}

describe('each model keeps its own tolerances', () => {
    it('two models with different welds, edited in turn, each weld at their own', async () => {
        await loadKernel();
        const a = modelUnder(coarse);
        const b = modelUnder(fine);
        // Interleaved: a, b, a, b. A 0.1 mm gap is inside a's 1 mm weld
        // and far outside b's 0.1 µm one.
        await drawL(a, 1e-4, 1);
        await drawL(b, 1e-4, 1);
        await drawL(a, 1e-4, 2);
        await drawL(b, 1e-4, 2);
        expect(query(a).counts().vertexCount).toBe(3);
        expect(query(b).counts().vertexCount).toBe(4);
        // Each save records its own model's tolerances, whichever loaded last.
        expect(saveModel(a).tolerances).toEqual(coarse);
        expect(saveModel(b).tolerances).toEqual(fine);
    });

    it('undo and redo on one model leave the other model\'s tolerances alone', async () => {
        await loadKernel();
        const a = modelUnder(coarse);
        const b = modelUnder(fine);
        await drawL(a, 1e-4, 1);
        expect(undo(a)).toBe(true);
        expect(redo(a)).toBe(true);
        await drawL(b, 1e-4, 1);
        await drawL(b, 1e-4, 2);
        await drawL(a, 1e-4, 2);
        expect(query(a).counts().vertexCount).toBe(3);
        expect(query(b).counts().vertexCount).toBe(4);
    });

    it('a model used alone sees what was in force, and a call puts back what it found', async () => {
        await loadKernel();
        const a = modelUnder(coarse);
        // The load put a's tolerances in force, as before.
        expect(toleranceContext.hostLinear).toBe(1e-3);
        const b = modelUnder(fine);
        expect(toleranceContext.hostLinear).toBe(1e-7);
        await drawL(a, 1e-4, 1);
        // Editing a ran under a's weld, then put b's (in force) back.
        expect(toleranceContext.hostLinear).toBe(1e-7);
        expect(saveModel(b).tolerances).toEqual(fine);
        const copy = a.clone();
        await drawL(copy, 1e-4, 2);
        expect(query(copy).counts().vertexCount).toBe(3);
    });

    it('a weld the host sets afterwards holds for every model, as before', async () => {
        await loadKernel();
        const a = modelUnder(coarse);
        const b = modelUnder(fine);
        toleranceContext.update({ linearTolerance: 1e-7 });
        configureTolerances({ linearRatio: 1e-6, planarityRatio: 1e-6 });
        await drawL(a, 1e-4, 1);
        await drawL(a, 1e-4, 2);
        expect(query(a).counts().vertexCount).toBe(4);
        expect(saveModel(a).tolerances).toEqual(fine);
        expect(saveModel(b).tolerances).toEqual(fine);
    });

    it('a new model reads whatever is in force', async () => {
        await loadKernel();
        modelUnder(coarse);
        const fresh = new Model();
        expect(saveModel(fresh).tolerances).toEqual(coarse);
    });

    describe('a Boolean of two models: the edited model governs', () => {
        const square = (z: number, x0: number, side: number) => ({ kind: 'rectangle', corners: [[x0, 0, z], [x0 + side, 0, z], [x0 + side, side, z], [x0, side, z]] } as const);
        /** A unit box under `mine`, and a half box under `theirs` standing `gap` above its top, united. */
        async function uniteBoxes(mine: MeshTolerances, theirs: MeshTolerances, gap: number) {
            await loadKernel();
            const a = modelUnder(mine);
            expect((await draw.cuboid(a, { base: square(0, 0, 1), height: 1 })).ok).toBe(true);
            const b = modelUnder(theirs);
            expect((await draw.cuboid(b, { base: square(1 + gap, 0.25, 0.5), height: 0.5 })).ok).toBe(true);
            const r = await unite(a, { other: b });
            expect(r.ok).toBe(true);
            return { r, faces: query(a).counts().faceCount, saved: saveModel(a).tolerances };
        }

        it('a coarser other model: the edited model\'s weld decides, and a warning says so', async () => {
            // A 0.5 mm gap: inside the other model's 1 mm weld, outside this one's 0.1 µm.
            const { r, faces, saved } = await uniteBoxes(fine, coarse, 5e-4);
            expect(faces).toBe(12); // two solids, apart, as this model reads the gap
            expect(r.notices.map((n) => [n.level, n.code])).toContainEqual(['warning', 'other-coarser']);
            expect(saved).toEqual(fine); // its own tolerances, unchanged
        });

        it('a finer other model: no warning, and the edited model\'s weld closes the gap', async () => {
            const { r, faces, saved } = await uniteBoxes(coarse, fine, 5e-4);
            expect(faces).toBe(10); // one solid
            expect(r.notices.map((n) => n.code)).not.toContain('other-coarser');
            expect(saved).toEqual(coarse);
        });

        it('two models under the same tolerances: no warning', async () => {
            const { r } = await uniteBoxes(fine, fine, 0);
            expect(r.notices.map((n) => n.code)).not.toContain('other-coarser');
        });
    });

    describe('configureTolerances(model, …) and toleranceSettings(model)', () => {
        it('set one model\'s tolerances; the other keeps its own', async () => {
            await loadKernel();
            const a = new Model();
            const b = new Model();
            expect(configureTolerances(a, coarse)).toEqual(coarse);
            expect(configureTolerances(b, fine)).toEqual(fine);
            expect(toleranceSettings(a)).toEqual(coarse);
            await drawL(a, 1e-4, 1);
            await drawL(b, 1e-4, 1);
            await drawL(a, 1e-4, 2);
            await drawL(b, 1e-4, 2);
            expect(query(a).counts().vertexCount).toBe(3);
            expect(query(b).counts().vertexCount).toBe(4);
            expect(saveModel(a).tolerances).toEqual(coarse);
            // Nothing program-wide changed.
            expect(toleranceSettings()).toEqual({ linearRatio: KERNEL_TOLERANCES.linearRatio, planarityRatio: KERNEL_TOLERANCES.planarityRatio });
        });

        it('a setting left out stays, a value that is not a finite positive number is ignored', async () => {
            await loadKernel();
            const a = modelUnder(coarse);
            expect(configureTolerances(a, { linearRatio: 2e-3, planarityRatio: Number.NaN })).toEqual({ ...coarse, linearRatio: 2e-3 });
            expect(configureTolerances(a, KERNEL_TOLERANCES)).toEqual({ weld: 1e-3, linearRatio: KERNEL_TOLERANCES.linearRatio, planarityRatio: KERNEL_TOLERANCES.planarityRatio });
        });

        it('the program-wide form still sets every model, the weld included', async () => {
            await loadKernel();
            const a = new Model();
            configureTolerances(a, coarse);
            expect(configureTolerances(fine)).toEqual(fine);
            expect(toleranceSettings(a)).toEqual(fine);
        });
    });
});
