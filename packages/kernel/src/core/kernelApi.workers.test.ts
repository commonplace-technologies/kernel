/**
 * A verb run on a worker (`workers`, `VerbWorker.ts`): the same answer as
 * on the page, kept as one step; a cancel lands while the worker works;
 * a model changed meanwhile is left as it is. The worker here is a fake
 * that serves verbs in this process, each message copied as a real
 * worker's would be and handed over a turn later.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { meshOf } from './half-edge/ModelTable';
import { modelOf, type Model } from './Model';
import { historyOf, undo } from './commands/ModelHistory';
import { draw, toleranceContext, unite, type VerbResult } from './kernelApi';
import { configureTolerances, KERNEL_TOLERANCES } from '../kernel/index';
import { loadModel, query, saveModel } from './modelApi';
import type { MeshDocument, MeshTolerances } from './half-edge/MeshDocument';
import { serveVerbsOn } from './verbs/VerbWorker';
import type { ReadWorkerLike, ReadWorkerScope } from './io/generated-import/readWorker';

type P = [number, number, number];
const json = (m: Model) => JSON.stringify(meshOf(m).toJSON());

/** Workers that serve verbs in this process; `hold` keeps every answer back. */
function fakeWorkers(hold = false) {
    const made: (ReadWorkerLike & { ended: boolean })[] = [];
    return {
        made,
        count: 1,
        create(): ReadWorkerLike {
            const w: ReadWorkerLike & { ended: boolean } = {
                ended: false,
                onmessage: null,
                onerror: null,
                postMessage: (m) => { setTimeout(() => { if (!w.ended) scope.onmessage?.({ data: structuredClone(m) }); }); },
                terminate: () => { w.ended = true; },
            };
            const scope: ReadWorkerScope = {
                onmessage: null,
                postMessage: (m) => { if (!hold) setTimeout(() => { if (!w.ended) w.onmessage?.({ data: structuredClone(m) }); }); },
            };
            serveVerbsOn(scope);
            made.push(w);
            return w;
        },
    };
}

async function cylinder(x: number): Promise<Model> {
    const model = modelOf(new HalfEdgeMesh());
    const center: P = [x, 0, 0];
    const r = await draw.cuboid(model, {
        base: { kind: 'sector', center, rim: [x + 1, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 },
        height: 2,
    });
    expect(r.ok).toBe(true);
    return model;
}

function expectRefused<T>(r: VerbResult<T>, code: string, kind: string) {
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe(code);
    expect(r.error?.kind).toBe(kind);
}

describe('a verb on a worker', () => {
    it('answers as on the page, as one step that undoes', async () => {
        const [a, b] = [await cylinder(0), await cylinder(0)];
        const [otherA, otherB] = [await cylinder(1.2), await cylinder(1.2)];
        const start = json(a);
        const workers = fakeWorkers();
        const onPage = await unite(b, { other: otherB });
        const onWorker = await unite(a, { other: otherA }, { workers });
        expect(onPage.ok).toBe(true);
        expect(onWorker.ok).toBe(true);
        expect(workers.made).toHaveLength(1);
        expect(workers.made[0].ended).toBe(true);
        expect(meshOf(a).faces.size).toBe(meshOf(b).faces.size);
        expect(meshOf(a).vertices.size).toBe(meshOf(b).vertices.size);
        // The result names the model's own entities.
        for (const id of onWorker.created.faces) expect(meshOf(a).faces.has(id)).toBe(true);
        // The other model crossed as a copy; the page's is as it was.
        expect(meshOf(otherA).faces.size).toBe(meshOf(otherB).faces.size);
        expect(undo(a)).toBe(true);
        expect(json(a)).toBe(start);
    });

    it('a signal aborted while the worker works ends it and changes nothing', async () => {
        const model = await cylinder(0);
        const other = await cylinder(1.2);
        const before = json(model);
        const step = historyOf(meshOf(model)).lastStep();
        const workers = fakeWorkers();
        const controller = new AbortController();
        const pending = unite(model, { other }, { workers, signal: controller.signal });
        controller.abort();
        const r = await pending;
        expectRefused(r, 'canceled', 'stopped');
        expect(r.error?.message).toBe('Unite was canceled before it finished. Nothing was changed.');
        expect(workers.made[0].ended).toBe(true);
        expect(json(model)).toBe(before);
        expect(historyOf(meshOf(model)).lastStep()).toBe(step);
    });

    it('a time limit ends a worker that has not answered', async () => {
        const model = await cylinder(0);
        const other = await cylinder(1.2);
        const before = json(model);
        const workers = fakeWorkers(true);
        const r = await unite(model, { other }, { workers, timeLimit: 30 });
        expectRefused(r, 'timed-out', 'stopped');
        expect(workers.made[0].ended).toBe(true);
        expect(json(model)).toBe(before);
    });

    it('a model changed on the page meanwhile keeps that change and refuses model-changed', async () => {
        const model = await cylinder(0);
        const other = await cylinder(1.2);
        const pending = unite(model, { other }, { workers: fakeWorkers() });
        const drawn = await draw.cuboid(model, {
            base: { kind: 'sector', center: [9, 0, 0], rim: [10, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 },
            height: 2,
        });
        expect(drawn.ok).toBe(true);
        const after = json(model);
        const r = await pending;
        expectRefused(r, 'model-changed', 'stopped');
        expect(r.error?.message).toBe('Unite finished after the model had changed, so its result was not kept. Nothing was changed.');
        expect(json(model)).toBe(after);
    });

    it('refuses an operand or option that is a function, before any worker starts', async () => {
        const model = await cylinder(0);
        const workers = fakeWorkers();
        const r = await unite(model, { other: model }, { workers, onProgress: () => undefined } as never);
        expectRefused(r, 'invalid-operands', 'operands');
        expect(r.error?.message).toBe('unite: options.onProgress is a function, and a function cannot be sent to a worker. Run it without workers.');
        expect(workers.made).toHaveLength(0);
    });

    it('a dry run on a worker answers and keeps nothing', async () => {
        const model = await cylinder(0);
        const other = await cylinder(1.2);
        const before = json(model);
        const r = await unite(model, { other }, { workers: fakeWorkers(), dryRun: true });
        expect(r.ok).toBe(true);
        expect(json(model)).toBe(before);
    });

    describe('each model keeps its own tolerances on the worker', () => {
        afterEach(() => {
            toleranceContext.resetLinear();
            configureTolerances(KERNEL_TOLERANCES);
        });
        const coarse: MeshTolerances = { weld: 1e-3, linearRatio: 1e-3, planarityRatio: 1e-3 };
        const fine: MeshTolerances = { weld: 1e-7, linearRatio: 1e-6, planarityRatio: 1e-6 };
        const square = (z: number, x0: number, side: number) => ({ kind: 'rectangle', corners: [[x0, 0, z], [x0 + side, 0, z], [x0 + side, side, z], [x0, side, z]] } as const);
        function modelUnder(tolerances: MeshTolerances): Model {
            const doc = saveModel(modelOf(new HalfEdgeMesh())) as MeshDocument & { tolerances: MeshTolerances };
            const loaded = loadModel(JSON.parse(JSON.stringify({ ...doc, tolerances })));
            if (!loaded.ok) throw new Error(loaded.error.message);
            return loaded.model;
        }

        it('a coarser other model: the same answer and warning as on the page', async () => {
            const answers = [];
            for (const workers of [undefined, fakeWorkers()]) {
                const a = modelUnder(fine);
                expect((await draw.cuboid(a, { base: square(0, 0, 1), height: 1 })).ok).toBe(true);
                const b = modelUnder(coarse);
                expect((await draw.cuboid(b, { base: square(1 + 5e-4, 0.25, 0.5), height: 0.5 })).ok).toBe(true);
                const r = await unite(a, { other: b }, workers ? { workers } : {});
                expect(r.ok).toBe(true);
                answers.push({ faces: query(a).counts().faceCount, codes: r.notices.map((n) => n.code), saved: saveModel(a).tolerances });
            }
            expect(answers[1]).toEqual(answers[0]);
            expect(answers[1].faces).toBe(12);
            expect(answers[1].codes).toContain('other-coarser');
            expect(answers[1].saved).toEqual(fine);
        });
    });
});
