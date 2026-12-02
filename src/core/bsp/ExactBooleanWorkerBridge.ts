/**
 * ADR-118 — WHERE the exact Boolean of a curved commit runs, first, before
 * the BSP soup is tried (host code, ruling
 * 2026-10-24): a Web Worker (`exact-boolean.worker.ts`), so the imprint and
 * classification (0.5–2.3 s on the curved fixtures) never take a frame
 * from the main thread. The main thread pays for serializing the two
 * operands (`meshToJSON`, then the structured clone of `postMessage`) and
 * for parsing and rebuilding the result.
 *
 * - **Request ids.** Each job has an id; the answer names it.
 * - **One job at a time**, in order. A job waits in the queue until the
 *   one before it has answered.
 * - **Cancel and supersede.** `cancel()` drops a queued job, and stops a
 *   running one by terminating the worker (a synchronous solver cannot be
 *   interrupted otherwise; the next job starts a fresh one). A job given a
 *   `session` cancels every job of an older session: a newer Bake or
 *   Solidify supersedes the refinement of an older one, whose result could
 *   no longer be applied.
 * - **No wall-clock limit by default.** A job runs until it answers, is
 *   canceled (any command the document runs cancels the refinement that
 *   asked for it, and a newer Bake or Solidify supersedes it) or its
 *   worker fails. A limit on elapsed time made the result depend on how
 *   busy the machine was: a job cut off under load was answered by the
 *   BSP engine instead, a faceted result where the exact one exists
 *   (manual test 2026-11-22, NIST FTC 08: 14,771 facets after 16 minutes
 *   under load, the exact 199 faces alone), against that decision. A caller
 *   (a test) may still pass `timeoutMs`; a job not answered by then is
 *   stopped as a cancel is and comes back `timeout`.
 * - **No worker** (`typeof Worker === 'undefined'`, as under vitest, or a
 *   worker that cannot be constructed): the job runs in-process, after the
 *   caller's commit, on an idle callback (`setTimeout(0)` where there is
 *   none). That does block for the engine's duration; it is never the
 *   browser path. It cannot be timed out (it is synchronous) but can be
 *   canceled until it starts. A worker that errors fails its job, and the
 *   next job starts a new worker.
 *
 * Never rejects: every way a job ends is an {@link ExactBooleanOutcome}.
 * @see ADR-118
 * @internal
 */
import type { ExactBooleanJob, ExactBooleanJobResult } from './ExactBoolean';
import type { ExactBooleanWorkerIn, ExactBooleanWorkerOut } from './ExactBooleanWorkerHandler';
import { exactTopologyState } from '../half-edge/ExactTopologyState';

/**
 * Minimum surface of a worker (the native `Worker` matches by shape).
 * @internal
 */
export interface ExactBooleanWorkerLike {
    postMessage(msg: unknown, transfer?: Transferable[]): void;
    terminate(): void;
    onmessage: ((ev: MessageEvent) => void) | null;
    onerror?: ((ev: unknown) => void) | null;
}

/**
 * How a job ended.
 * @internal
 */
export type ExactBooleanOutcome =
    | (ExactBooleanJobResult & { where: 'worker' | 'main'; ms: number })
    | { kind: 'cancelled' }
    | { kind: 'timeout' }
    | { kind: 'failed'; reason: string };

/**
 * One job in the bridge.
 * @internal
 */
export interface ExactBooleanTicket {
    readonly id: number;
    readonly promise: Promise<ExactBooleanOutcome>;
    cancel(): void;
}

/**
 * @internal
 */
export interface ExactBooleanBridge {
    run(job: ExactBooleanJob, opts?: { session?: number; timeoutMs?: number }): ExactBooleanTicket;
    /** Jobs queued or running. */
    readonly pending: number;
    /** Cancel every job and stop the worker. */
    dispose(): void;
}

/**
 * @internal
 */
export interface ExactBooleanBridgeOptions {
    /**
     * Start a worker; `null` (or a factory returning `null`, or throwing)
     * runs every job in-process. Default: the module worker where `Worker`
     * exists.
     */
    workerFactory?: (() => ExactBooleanWorkerLike | null) | null;
    /** Per job, worker only. Default: none (see the module doc). */
    timeoutMs?: number;
    /** When an in-process job runs. Default: an idle callback, else `setTimeout(0)`. */
    schedule?: (run: () => void) => void;
}

function defaultWorkerFactory(): ExactBooleanWorkerLike | null {
    if (typeof Worker === 'undefined') return null;
    return new Worker(new URL('./exact-boolean.worker.ts', import.meta.url), { type: 'module' }) as unknown as ExactBooleanWorkerLike;
}

function defaultSchedule(run: () => void): void {
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof idle === 'function') idle(run, { timeout: 500 });
    else setTimeout(run, 0);
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The worker's answer as a job result. */
function decode(out: Extract<ExactBooleanWorkerOut, { ok: true }>): ExactBooleanJobResult {
    if ('result' in out) return out.result;
    return JSON.parse(new TextDecoder().decode(new Uint8Array(out.bytes))) as ExactBooleanJobResult;
}

interface Entry {
    id: number;
    job: ExactBooleanJob;
    session: number | undefined;
    /** `undefined`: no limit. */
    timeoutMs: number | undefined;
    state: 'queued' | 'running' | 'done';
    where: 'worker' | 'main' | null;
    timer: ReturnType<typeof setTimeout> | null;
    resolve: (o: ExactBooleanOutcome) => void;
}

/**
 * A bridge (see the module doc). The worker starts on the first job.
 * @internal
 */
export function createExactBooleanBridge(opts: ExactBooleanBridgeOptions = {}): ExactBooleanBridge {
    const factory = opts.workerFactory === undefined ? defaultWorkerFactory : opts.workerFactory;
    const schedule = opts.schedule ?? defaultSchedule;
    const defaultTimeout = opts.timeoutMs;
    let worker: ExactBooleanWorkerLike | null = null;
    let noWorker = factory === null;
    let nextId = 1;
    let newestSession = -Infinity;
    const queue: Entry[] = [];
    let running: Entry | null = null;

    function finish(e: Entry, o: ExactBooleanOutcome): void {
        if (e.state === 'done') return;
        e.state = 'done';
        if (e.timer) clearTimeout(e.timer);
        e.timer = null;
        if (running === e) running = null;
        const i = queue.indexOf(e);
        if (i >= 0) queue.splice(i, 1);
        e.resolve(o);
    }

    function stopWorker(): void {
        const w = worker;
        worker = null;
        if (!w) return;
        w.onmessage = null;
        if ('onerror' in w) w.onerror = null;
        try { w.terminate(); } catch { /* already gone */ }
    }

    function workerOrNull(): ExactBooleanWorkerLike | null {
        if (worker || noWorker) return worker;
        let w: ExactBooleanWorkerLike | null = null;
        try {
            w = factory ? factory() : null;
        } catch {
            w = null;
        }
        if (!w) {
            noWorker = true;
            return null;
        }
        w.onmessage = (ev: MessageEvent) => {
            const out = ev.data as ExactBooleanWorkerOut;
            const e = running;
            if (!e || e.id !== out.id) return;
            if (!out.ok) finish(e, { kind: 'failed', reason: out.reason });
            else {
                try {
                    finish(e, { ...decode(out), where: 'worker', ms: out.ms });
                } catch (err) {
                    finish(e, { kind: 'failed', reason: `decode-threw: ${err instanceof Error ? err.message : String(err)}` });
                }
            }
            pump();
        };
        w.onerror = (ev: unknown) => {
            // A dead worker fails its job; the next job starts a new one.
            stopWorker();
            const e = running;
            const msg = typeof ev === 'object' && ev && 'message' in ev ? String((ev as { message: unknown }).message) : 'worker error';
            if (e) finish(e, { kind: 'failed', reason: `worker-error: ${msg}` });
            pump();
        };
        worker = w;
        return w;
    }

    function startOnWorker(e: Entry, w: ExactBooleanWorkerLike): void {
        e.where = 'worker';
        const msg: ExactBooleanWorkerIn = { id: e.id, job: e.job, topology: exactTopologyState() };
        if (e.timeoutMs !== undefined) {
            e.timer = setTimeout(() => {
                if (running !== e) return;
                stopWorker();
                finish(e, { kind: 'timeout' });
                pump();
            }, e.timeoutMs);
        }
        try {
            w.postMessage(msg);
        } catch (err) {
            stopWorker();
            finish(e, { kind: 'failed', reason: `post-threw: ${err instanceof Error ? err.message : String(err)}` });
            pump();
        }
    }

    function startInProcess(e: Entry): void {
        e.where = 'main';
        schedule(() => {
            if (e.state === 'done') { pump(); return; }
            void (async () => {
                const t0 = now();
                try {
                    const mod = await import('./ExactBooleanWorkerHandler');
                    if (e.state === 'done') return;
                    // The same handler the worker runs; this thread's own
                    // topology state already holds.
                    const out = await mod.handleExactBooleanMessage({ id: e.id, job: e.job });
                    if (!out.ok) finish(e, { kind: 'failed', reason: out.reason });
                    else finish(e, { ...decode(out), where: 'main', ms: now() - t0 });
                } catch (err) {
                    finish(e, { kind: 'failed', reason: `run-threw: ${err instanceof Error ? err.message : String(err)}` });
                } finally {
                    if (running === e) running = null;
                    pump();
                }
            })();
        });
    }

    let held = false;

    function pump(): void {
        if (running || held) return;
        const e = queue.find((x) => x.state === 'queued');
        if (!e) return;
        e.state = 'running';
        running = e;
        const w = workerOrNull();
        if (w) startOnWorker(e, w);
        else startInProcess(e);
    }

    function cancel(e: Entry): void {
        if (e.state === 'done') return;
        const wasRunningOnWorker = running === e && e.where === 'worker';
        finish(e, { kind: 'cancelled' });
        if (wasRunningOnWorker) stopWorker();
        // An in-process job that has started cannot be stopped; its result
        // is dropped (finish already resolved), and the queue moves on when
        // it returns.
        if (!(running && running.where === 'main')) pump();
    }

    return {
        run(job, runOpts = {}): ExactBooleanTicket {
            const session = runOpts.session;
            if (session !== undefined && session > newestSession) {
                newestSession = session;
                held = true;
                try {
                    for (const old of [...queue]) {
                        if (old.session !== undefined && old.session < session) cancel(old);
                    }
                } finally {
                    held = false;
                }
            }
            let resolve!: (o: ExactBooleanOutcome) => void;
            const promise = new Promise<ExactBooleanOutcome>((r) => { resolve = r; });
            const e: Entry = {
                id: nextId++, job, session, timeoutMs: runOpts.timeoutMs ?? defaultTimeout,
                state: 'queued', where: null, timer: null, resolve,
            };
            queue.push(e);
            pump();
            return { id: e.id, promise, cancel: () => cancel(e) };
        },
        get pending() {
            return queue.length;
        },
        dispose(): void {
            for (const e of [...queue]) finish(e, { kind: 'cancelled' });
            running = null;
            stopWorker();
        },
    };
}

let shared: ExactBooleanBridge | null = null;

/**
 * The app's bridge, made on first use.
 * @internal
 */
export function exactBooleanBridge(): ExactBooleanBridge {
    shared ??= createExactBooleanBridge();
    return shared;
}

/**
 * Replace the app's bridge (`null` disposes it and restores the default
 * on next use). For tests.
 * @internal
 */
export function setExactBooleanBridge(next: ExactBooleanBridge | null): void {
    if (shared && shared !== next) shared.dispose();
    shared = next;
}
