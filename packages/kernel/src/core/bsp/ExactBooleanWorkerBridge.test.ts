/**
 * ADR-118 — the exact Boolean's worker and its bridge. Vitest has no real
 * Web Worker, so the bridge gets fake workers: one that loops `postMessage`
 * back through the real handler (`handleExactBooleanMessage`, the
 * worker's own code, after a structured clone, the result transferred as
 * bytes), and ones that never answer or that fail, for the cancel,
 * supersede, timeout and error paths. The in-process fallback runs the
 * same handler after the bridge's schedule, never synchronously.
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { handleExactBooleanMessage, type ExactBooleanWorkerIn, type ExactBooleanWorkerOut } from './ExactBooleanWorkerHandler';
import { createExactBooleanBridge, type ExactBooleanWorkerLike } from './ExactBooleanWorkerBridge';
import type { ExactBooleanJob } from './ExactBoolean';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return m;
}
/** Two cubes in general position: the exact engine's cheapest fixture. */
const job = (op: ExactBooleanJob['op'] = 'union'): ExactBooleanJob => ({
    op,
    a: meshToJSON(box(v(0, 0, 0), v(1, 1, 1))),
    b: meshToJSON(box(v(0.5, 0.4, 0.3), v(1.5, 1.4, 1.3))),
});

/** A fake worker that answers through the real handler on `flush()`. */
function loopback(): { worker: ExactBooleanWorkerLike; posted: ExactBooleanWorkerIn[]; transfers: number; terminated: number; flush(): Promise<void> } {
    const queue: ExactBooleanWorkerIn[] = [];
    const state = {
        posted: [] as ExactBooleanWorkerIn[],
        transfers: 0,
        terminated: 0,
        worker: null as unknown as ExactBooleanWorkerLike,
        async flush() {
            while (queue.length > 0) {
                const msg = queue.shift()!;
                const out = await handleExactBooleanMessage(msg);
                if ('bytes' in out) state.transfers++;
                state.worker.onmessage?.({ data: structuredClone(out) } as MessageEvent);
            }
        },
    };
    state.worker = {
        onmessage: null,
        onerror: null,
        postMessage(msg: unknown) {
            const m = structuredClone(msg) as ExactBooleanWorkerIn;
            state.posted.push(m);
            queue.push(m);
        },
        terminate() { state.terminated++; queue.length = 0; },
    };
    return state;
}

/** A fake worker that takes every job and never answers. */
function silent(): { worker: ExactBooleanWorkerLike; posted: number[]; terminated: number } {
    const s = { posted: [] as number[], terminated: 0, worker: null as unknown as ExactBooleanWorkerLike };
    s.worker = {
        onmessage: null,
        onerror: null,
        postMessage(msg: unknown) { s.posted.push((msg as ExactBooleanWorkerIn).id); },
        terminate() { s.terminated++; },
    };
    return s;
}

describe('the worker handler', () => {
    it('runs the exact Boolean on serialized operands and returns the result as transferable bytes', async () => {
        const out = await handleExactBooleanMessage({ id: 7, job: job('union') });
        expect(out.id).toBe(7);
        expect(out.ok).toBe(true);
        const bytes = (out as Extract<ExactBooleanWorkerOut, { bytes: ArrayBuffer }>).bytes;
        expect(bytes).toBeInstanceOf(ArrayBuffer);
        const r = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
        expect(r.kind).toBe('exact');
        const mesh = new HalfEdgeMesh();
        meshFromJSON(mesh, r.mesh);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) - (2 - 0.5 * 0.6 * 0.7))).toBeLessThan(1e-9);
    }, 60_000);

    it('returns a typed refusal, not an error, for operands the engine does not take', async () => {
        const empty = meshToJSON(new HalfEdgeMesh());
        const out = await handleExactBooleanMessage({ id: 1, job: { op: 'union', a: empty, b: job().b } });
        expect(out.ok).toBe(true);
        const r = JSON.parse(new TextDecoder().decode(new Uint8Array((out as { bytes: ArrayBuffer }).bytes)));
        expect(r).toMatchObject({ kind: 'refused', stage: 'skip', reason: 'empty-operand' });
    });
});

describe('the bridge', () => {
    it('sends each job by id and resolves it with the decoded result', async () => {
        const fake = loopback();
        const bridge = createExactBooleanBridge({ workerFactory: () => fake.worker });
        const t1 = bridge.run(job('union'));
        const t2 = bridge.run(job('intersection'));
        expect(t1.id).not.toBe(t2.id);
        // One job at a time: the second waits until the first has answered.
        expect(fake.posted.map((m) => m.id)).toEqual([t1.id]);
        // The main thread's topology state goes with each job.
        expect(fake.posted[0].topology).toBeDefined();
        await fake.flush();
        await fake.flush();
        const [o1, o2] = await Promise.all([t1.promise, t2.promise]);
        expect(o1).toMatchObject({ kind: 'exact', where: 'worker' });
        expect(o2).toMatchObject({ kind: 'exact', where: 'worker' });
        expect(fake.posted.map((m) => m.id)).toEqual([t1.id, t2.id]);
        expect(fake.transfers).toBe(2);
        expect(bridge.pending).toBe(0);
    }, 60_000);

    it('cancel drops a queued job, and stops a running one by terminating the worker', async () => {
        const fake = silent();
        let made = 0;
        const bridge = createExactBooleanBridge({ workerFactory: () => { made++; return fake.worker; } });
        const t1 = bridge.run(job());
        const t2 = bridge.run(job());
        t2.cancel();
        expect(await t2.promise).toEqual({ kind: 'canceled' });
        expect(fake.posted).toEqual([t1.id]);
        t1.cancel();
        expect(await t1.promise).toEqual({ kind: 'canceled' });
        expect(fake.terminated).toBe(1);
        // The next job starts a fresh worker.
        const t3 = bridge.run(job());
        expect(made).toBe(2);
        expect(fake.posted).toEqual([t1.id, t3.id]);
        bridge.dispose();
        expect(await t3.promise).toEqual({ kind: 'canceled' });
    });

    it('a job of a newer session supersedes every job of an older one', async () => {
        const fake = silent();
        const bridge = createExactBooleanBridge({ workerFactory: () => fake.worker });
        const a1 = bridge.run(job(), { session: 1 });
        const a2 = bridge.run(job(), { session: 1 });
        const b1 = bridge.run(job(), { session: 2 });
        expect(await a1.promise).toEqual({ kind: 'canceled' });
        expect(await a2.promise).toEqual({ kind: 'canceled' });
        expect(fake.terminated).toBe(1);
        expect(fake.posted).toEqual([a1.id, b1.id]);
        bridge.dispose();
    });

    it('a worker job that does not answer in time comes back as a timeout, and the queue moves on', async () => {
        const fake = silent();
        const bridge = createExactBooleanBridge({ workerFactory: () => fake.worker, timeoutMs: 20 });
        const t1 = bridge.run(job());
        const t2 = bridge.run(job(), { timeoutMs: 20 });
        expect(await t1.promise).toEqual({ kind: 'timeout' });
        expect(fake.terminated).toBe(1);
        expect(fake.posted).toEqual([t1.id, t2.id]);
        expect(await t2.promise).toEqual({ kind: 'timeout' });
    });

    it('by default a job has no wall-clock limit: a slow worker is waited for, never cut off (determinism, R1)', async () => {
        // Manual test 2026-11-22 (NIST FTC 08): the 60 s default cut the job
        // off on a busy machine, and the BSP fallback committed 14,771
        // facets where the exact engine gives 199 faces. Elapsed time must
        // not change a result.
        vi.useFakeTimers();
        try {
            const fake = loopback();
            const bridge = createExactBooleanBridge({ workerFactory: () => fake.worker });
            const t1 = bridge.run(job('difference'));
            let settled = false;
            void t1.promise.then(() => { settled = true; });
            await vi.advanceTimersByTimeAsync(60 * 60_000);
            expect(settled).toBe(false);
            expect(fake.terminated).toBe(0);
            vi.useRealTimers();
            await fake.flush();
            const out = await t1.promise;
            expect(out).toMatchObject({ kind: 'exact', where: 'worker' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('a worker that errors fails its job', async () => {
        const fake = silent();
        const bridge = createExactBooleanBridge({ workerFactory: () => fake.worker });
        const t1 = bridge.run(job());
        fake.worker.onerror?.({ message: 'boom' });
        expect(await t1.promise).toEqual({ kind: 'failed', reason: 'worker-error: boom' });
    });

    it('without a worker the job runs in-process, after the schedule, not at once', async () => {
        const scheduled: Array<() => void> = [];
        const bridge = createExactBooleanBridge({ workerFactory: null, schedule: (run) => { scheduled.push(run); } });
        const t1 = bridge.run(job('difference'));
        let settled = false;
        void t1.promise.then(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(scheduled.length).toBe(1);
        scheduled.shift()!();
        const o = await t1.promise;
        expect(o).toMatchObject({ kind: 'exact', where: 'main' });
        // A factory that returns nothing, or throws, is the same.
        const b2 = createExactBooleanBridge({ workerFactory: () => { throw new Error('no worker'); }, schedule: (run) => run() });
        expect(await b2.run(job()).promise).toMatchObject({ kind: 'exact', where: 'main' });
        // A cancel before it starts drops it.
        const b3 = createExactBooleanBridge({ workerFactory: null, schedule: (run) => { scheduled.push(run); } });
        const t3 = b3.run(job());
        t3.cancel();
        scheduled.shift()!();
        expect(await t3.promise).toEqual({ kind: 'canceled' });
    }, 60_000);
});
