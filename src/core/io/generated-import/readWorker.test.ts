import { describe, expect, it } from 'vitest';
import '../../kernel';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { meshOf } from '../../half-edge/ModelTable';
import { Matrix4, Vector3 } from '../../math/linear';
import { exportPlacements } from '../step/StepExporter';
import type { ReadProgress } from './readControl';
import { readOnWorker, serveReadsOn } from './readWorker';
import { sameThreadWorker } from './readWorker.testutil';
import { readStepBodies, type StepBodiesResult, type StepBody } from './stepBodies';

/** Three boxes of different sizes, each its own part, in millimeters. */
function threeBoxes(): Uint8Array {
    const placements = [1, 2, 4].map((s, i) => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(s, s / 2, 3 * s) });
        return { mesh, world: new Matrix4().makeTranslation(10 * i, 0, 0) };
    });
    const { text } = exportPlacements(placements, { projectName: 'boxes', author: '', timestamp: new Date(0), units: 'mm' });
    return new TextEncoder().encode(text);
}

const stepWorker = () => sameThreadWorker((scope) => serveReadsOn(scope, { step: (bytes, options) => readStepBodies(bytes, options) }));

describe('readOnWorker: a read run on a worker', () => {
    it('reads the same bodies, and hands each body over once, the same object the result lists', async () => {
        const plain = await readStepBodies(threeBoxes());
        const progress: ReadProgress[] = [];
        const handed: StepBody[] = [];
        const { worker, terminated } = stepWorker();
        const read = await readOnWorker<StepBodiesResult>({ count: 2, create: () => worker }, 'step', threeBoxes(), {
            onProgress: (p) => progress.push(p),
            onBody: (b: StepBody) => handed.push(b),
        });
        if (!plain.ok || !read.ok) throw new Error('not read');
        expect(read.bodies.map((b) => [b.id, b.mesh.faces.size, b.mesh.vertices.size, b.open])).toEqual(plain.bodies.map((b) => [b.id, b.mesh.faces.size, b.mesh.vertices.size, b.open]));
        expect(read.placements).toEqual(plain.placements);
        expect(read.ledger).toEqual(plain.ledger);
        expect(read.bodies.every((b) => b.mesh instanceof HalfEdgeMesh)).toBe(true);
        for (const b of read.bodies) expect(handed.find((h) => h.id === b.id)?.mesh).toBe(b.mesh);
        // A model crosses as its mesh and is that mesh's handle on this side.
        for (const b of read.bodies) expect(meshOf(b.model)).toBe(b.mesh);
        for (const h of handed) expect(meshOf(h.model)).toBe(h.mesh);
        expect(progress.some((p) => p.stage === 'build' && p.done === p.total)).toBe(true);
        expect(terminated()).toBe(true);
    });

    it('ends the worker and rejects with the abort reason when the signal fires', async () => {
        const abort = new AbortController();
        const { worker, terminated } = stepWorker();
        const read = readOnWorker({ count: 1, create: () => worker }, 'step', threeBoxes(), {
            signal: abort.signal, onProgress: () => abort.abort(),
        });
        await expect(read).rejects.toMatchObject({ name: 'AbortError' });
        expect(terminated()).toBe(true);
    });

    it('refuses an option that is a function, which cannot cross to the worker', async () => {
        const { worker } = stepWorker();
        const read = readOnWorker({ count: 1, create: () => worker }, 'step', threeBoxes(), { select: { where: () => true } } as never);
        await expect(read).rejects.toThrow(/options\.select\.where is a function/);
    });

    it('passes the reader\'s error back as a rejection', async () => {
        const { worker } = sameThreadWorker((scope) => serveReadsOn(scope, { step: async () => { throw new RangeError('no such part'); } }));
        await expect(readOnWorker({ count: 1, create: () => worker }, 'step', threeBoxes(), {})).rejects.toMatchObject({ name: 'RangeError', message: 'no such part' });
    });
});
