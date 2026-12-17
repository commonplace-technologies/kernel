import { describe, expect, it } from 'vitest';
import { paperFit, servePaperFits, type PaperFitResult } from '../../../paperFitApi';
import { sameThreadWorker } from '../../generated-import/readWorker.testutil';
import type { ReadWorkerLike } from '../../generated-import/readWorker';

/** A lumpy closed band (not developable), so the merge takes many steps and many pairs fail. */
const band = (nu: number, nv: number) => {
    const points = [];
    const triangles: [number, number, number][] = [];
    for (let i = 0; i <= nv; i++) for (let j = 0; j < nu; j++) {
        const th = Math.PI * (0.1 + (0.8 * i) / nv), ph = (2 * Math.PI * j) / nu;
        const r = 100 * (1 + 0.15 * Math.sin(3 * ph) * Math.sin(2 * th));
        points.push({ x: r * Math.sin(th) * Math.cos(ph), y: r * Math.sin(th) * Math.sin(ph), z: r * Math.cos(th) });
    }
    for (let i = 0; i < nv; i++) for (let j = 0; j < nu; j++) {
        const a = i * nu + j, b = i * nu + ((j + 1) % nu), c = a + nu, d = b + nu;
        triangles.push([a, c, b], [b, c, d]);
    }
    return { points, triangles };
};

const workers = (count: number, made: ReadWorkerLike[] = []) => ({
    count,
    create: () => { const { worker } = sameThreadWorker((scope) => servePaperFits(scope)); made.push(worker); return worker; },
});

const same = (r: PaperFitResult) => r.ok ? { pieces: r.pieces, faceCount: r.faceCount, largestDistance: r.largestDistance, leftOff: r.leftOff } : r;

describe('paperFit on workers', () => {
    it('gives the same pieces as without workers', { timeout: 60_000 }, async () => {
        const mesh = band(60, 30);
        const alone = paperFit(mesh, { gap: 1 });
        expect(alone.ok && alone.pieces.length).toBeGreaterThan(10);
        const made: ReadWorkerLike[] = [];
        const shared = await paperFit(mesh, { gap: 1, workers: workers(3, made) });
        expect(same(shared)).toEqual(same(alone));
        expect(made).toHaveLength(3);
    });
    it('refuses as without workers, as a Promise', async () => {
        const r = paperFit({ points: [{ x: 0, y: 0, z: 0 }], triangles: [[0, 0, 5]] }, { gap: 1, workers: workers(2) });
        expect(r).toBeInstanceOf(Promise);
        expect(await r).toEqual(paperFit({ points: [{ x: 0, y: 0, z: 0 }], triangles: [[0, 0, 5]] }, { gap: 1 }));
    });
    it('rejects when a worker fails', async () => {
        const broken = { count: 1, create: (): ReadWorkerLike => {
            const w: ReadWorkerLike = { onmessage: null, onerror: null, postMessage: () => { setTimeout(() => w.onerror?.({ message: 'boom' }), 0); }, terminate: () => undefined };
            return w;
        } };
        await expect(paperFit(band(24, 12), { gap: 1, workers: broken })).rejects.toThrow(/boom/);
    });
});
