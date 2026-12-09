/**
 * Runs scripts in workers: a fresh worker per run, with the next one
 * already loading the kernel (the warm spare), so a rerun waits only for
 * the script. Stop, and the time limit, terminate the worker.
 */
import type { InspectRequest, Inspection } from './inspect';
import type { MeshDrawing, WorkerMessage } from './protocol';
import type { Download, FlatDrawing, OpenedFile, TraceEntry } from './run';

export type RunEnd =
    | { status: 'done'; ms: number; meshes: MeshDrawing[]; flats: FlatDrawing[]; downloads: Download[]; error?: string; errorLine?: number }
    | { status: 'stopped' | 'timed-out'; ms: number }
    | { status: 'failed'; message: string };

export interface RunHandlers {
    /** The kernel is loaded and the script has started. */
    started(): void;
    print(line: string): void;
    trace(entry: TraceEntry): void;
}

interface Spare {
    worker: Worker;
    ready: Promise<void>;
    /** Set when the worker failed to load. */
    failed?: string;
}

function spawn(): Spare {
    const worker = new Worker(new URL('./run.worker.ts', import.meta.url), { type: 'module', name: 'testbed-run' });
    const spare: Spare = { worker, ready: Promise.resolve() };
    spare.ready = new Promise((resolve) => {
        const onMessage = (event: MessageEvent<WorkerMessage>): void => {
            if (event.data.type !== 'ready') return;
            worker.removeEventListener('message', onMessage);
            resolve();
        };
        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', (event) => {
            spare.failed = event.message || 'The run worker failed to load.';
            resolve();
        }, { once: true });
    });
    return spare;
}

export class Runner {
    private spare: Spare | null = null;
    /** The worker of the last finished run, kept until the next run. */
    private finished: Worker | null = null;
    private nextId = 1;
    private stopCurrent: ((status: 'stopped') => void) | null = null;

    /** How long a script may run before its worker is terminated. */
    timeLimitMs = 10_000;

    /** Load a worker ahead of the first run. */
    warm(): void {
        this.spare ??= spawn();
    }

    /** Whether a run is in flight. */
    get running(): boolean {
        return this.stopCurrent !== null;
    }

    /**
     * Ask the last finished run's worker about what it showed. `null` when
     * there is no finished run (none yet, or one is in flight) or the
     * request names nothing that is there.
     */
    inspect(request: InspectRequest): Promise<Inspection | null> {
        const worker = this.finished;
        if (!worker) return Promise.resolve(null);
        const queryId = this.nextId++;
        return new Promise((resolve) => {
            const onMessage = (event: MessageEvent<WorkerMessage>): void => {
                const m = event.data;
                if (m.type !== 'inspection' || m.queryId !== queryId) return;
                worker.removeEventListener('message', onMessage);
                resolve(m.inspection);
            };
            worker.addEventListener('message', onMessage);
            worker.postMessage({ type: 'inspect', queryId, request });
        });
    }

    /** Stop the run in flight, if any. */
    stop(): void {
        this.stopCurrent?.('stopped');
    }

    /** Run `source`; resolves when it ends however it ends. One run at a time: a second call while running is refused. */
    async run(source: string, handlers: RunHandlers, file: OpenedFile | null = null): Promise<RunEnd> {
        if (this.running) throw new Error('A run is already in flight.');
        const spare = this.spare ?? spawn();
        this.spare = spawn();
        this.finished?.terminate();
        this.finished = null;
        const { worker } = spare;
        const runId = this.nextId++;
        let started = 0;
        const clock: { timer?: ReturnType<typeof setTimeout> } = {};
        let settle!: (end: RunEnd) => void;
        const ended = new Promise<RunEnd>((resolve) => { settle = resolve; });
        let settled = false;
        const finish = (end: RunEnd, keep: boolean): void => {
            if (settled) return;
            settled = true;
            clearTimeout(clock.timer);
            this.stopCurrent = null;
            if (keep) this.finished = worker;
            else worker.terminate();
            settle(end);
        };
        this.stopCurrent = (status) => finish({ status, ms: started ? performance.now() - started : 0 }, false);
        worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => {
            const m = event.data;
            if (m.type === 'ready' || m.type === 'inspection' || m.runId !== runId) return;
            if (m.type === 'print') handlers.print(m.line);
            else if (m.type === 'trace') handlers.trace(m.entry);
            else finish({
                status: 'done', ms: m.ms, meshes: m.meshes, flats: m.flats, downloads: m.downloads,
                ...(m.error !== undefined ? { error: m.error } : {}),
                ...(m.errorLine !== undefined ? { errorLine: m.errorLine } : {}),
            }, true);
        });
        worker.addEventListener('error', (event) => {
            event.preventDefault();
            finish({ status: 'failed', message: event.message || 'The run worker failed.' }, false);
        });
        await spare.ready;
        if (settled) return ended;
        if (spare.failed) {
            finish({ status: 'failed', message: spare.failed }, false);
            return ended;
        }
        started = performance.now();
        clock.timer = setTimeout(() => finish({ status: 'timed-out', ms: performance.now() - started }, false), this.timeLimitMs);
        handlers.started();
        // The bytes are copied, not moved: the page keeps the file for the next run.
        worker.postMessage({ type: 'run', runId, source, file });
        return ended;
    }
}
