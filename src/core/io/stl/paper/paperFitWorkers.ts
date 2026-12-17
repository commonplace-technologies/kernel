/**
 * The paper fit's chart fits shared among workers. The page runs the fit
 * as steps (`paperFitSteps`) and, at each batch of fits the chart merge
 * asks for, keeps one share and posts the rest to workers that hold the
 * mesh; every worker answers with the very function the page uses
 * (`chartFitter`), so the pieces are the same as `runPaperFit`'s. Jobs
 * cross as typed arrays.
 * @internal
 */
import type { ReadWorkerLike, ReadWorkers, ReadWorkerScope } from '../../generated-import/readWorker';
import { chartFitter, type ChartAnswer, type ChartFitOptions, type ChartJob } from './paperCharts';
import { paperFitSteps, type PaperFitRun, type PaperFitSettings } from './paperFit';
import { topology, type TriMesh } from './paperMesh';
import type { Developable, Patch } from './paperSurface';
import type { V3 } from '../stlMath';

/** How many fits the merge asks for at once, at most, when they are shared among workers. */
const SPECULATE = 8;

type WireJob =
    | { kind: 'offer'; points: Float64Array; normals: Float64Array; centroids: Float64Array; areas: Float64Array }
    | { kind: 'chart'; tris: Int32Array; flat: boolean }
    | { kind: 'final'; tris: Int32Array; prior: Developable | null };
type Init = { type: 'init'; pos: Float64Array; tri: Uint32Array; options: ChartFitOptions };
type Jobs = { type: 'jobs'; seq: number; jobs: WireJob[] };
type Reply = { seq: number; answers: ChartAnswer[] } | { seq: number; error: string };

const flat3 = (vs: readonly V3[]): Float64Array => {
    const out = new Float64Array(3 * vs.length);
    vs.forEach((v, i) => { out[3 * i] = v[0]; out[3 * i + 1] = v[1]; out[3 * i + 2] = v[2]; });
    return out;
};
const unflat3 = (a: Float64Array): V3[] => Array.from({ length: a.length / 3 }, (_, i): V3 => [a[3 * i], a[3 * i + 1], a[3 * i + 2]]);

function toWire(job: ChartJob): WireJob {
    if (job.kind === 'offer') {
        const p = job.patch;
        return { kind: 'offer', points: flat3(p.points), normals: flat3(p.normals), centroids: flat3(p.centroids), areas: Float64Array.from(p.areas) };
    }
    return job.kind === 'chart' ? { kind: 'chart', tris: Int32Array.from(job.tris), flat: job.flat } : { kind: 'final', tris: Int32Array.from(job.tris), prior: job.prior };
}

function fromWire(job: WireJob): ChartJob {
    if (job.kind === 'offer') {
        const patch: Patch = { points: unflat3(job.points), normals: unflat3(job.normals), centroids: unflat3(job.centroids), areas: Array.from(job.areas) };
        return { kind: 'offer', patch };
    }
    return job.kind === 'chart' ? { kind: 'chart', tris: Array.from(job.tris), flat: job.flat } : { kind: 'final', tris: Array.from(job.tris), prior: job.prior };
}

/**
 * Serve the paper fit's chart fits on a worker's scope: the first message
 * names the mesh, each later one a batch of fits to answer in order.
 * @internal
 */
export function servePaperFitsOn(scope: ReadWorkerScope): void {
    let fit: ((job: ChartJob) => ChartAnswer) | undefined;
    scope.onmessage = (event) => {
        const data = event.data as Init | Jobs;
        if (data.type === 'init') { fit = chartFitter(topology({ pos: data.pos, tri: data.tri }), data.options); return; }
        try {
            if (!fit) throw new Error('paper fit worker: no mesh yet');
            scope.postMessage({ seq: data.seq, answers: data.jobs.map((j) => fit!(fromWire(j))) } satisfies Reply);
        } catch (e) {
            scope.postMessage({ seq: data.seq, error: e instanceof Error ? e.message : String(e) } satisfies Reply);
        }
    };
}

/**
 * `runPaperFit` with its chart fits shared among the workers `workers`
 * makes (up to `count`) and the page: the same result. The workers end
 * with the fit.
 * @internal
 */
export async function runPaperFitOnWorkers(input: TriMesh, settings: PaperFitSettings, workers: ReadWorkers): Promise<PaperFitRun> {
    const top0 = topology(input);
    const options: ChartFitOptions = { gap: settings.gap, kinds: settings.kinds };
    const local = chartFitter(top0, options);
    const n = Math.max(0, Math.floor(workers.count));
    const steps = paperFitSteps(top0, { ...settings, speculate: n > 0 ? SPECULATE : 1 });
    if (n === 0) {
        for (let r = steps.next(); ; r = steps.next(r.value.map(local))) if (r.done) return r.value;
    }
    const pool: ReadWorkerLike[] = [];
    const waiting = new Map<number, { resolve: (a: ChartAnswer[]) => void; reject: (e: Error) => void }>();
    let failed: Error | undefined;
    const fail = (e: Error) => {
        failed ??= e;
        for (const w of waiting.values()) w.reject(e);
        waiting.clear();
    };
    let seq = 0;
    try {
        for (let k = 0; k < n; k++) {
            const w = workers.create();
            w.onmessage = (event) => {
                const reply = event.data as Reply;
                const at = waiting.get(reply.seq);
                if (!at) return;
                waiting.delete(reply.seq);
                if ('error' in reply) at.reject(new Error(reply.error)); else at.resolve(reply.answers);
            };
            w.onerror = (event) => fail(new Error(`paper fit worker failed: ${event instanceof Error ? event.message : String((event as { message?: unknown })?.message ?? event)}`));
            w.postMessage({ type: 'init', pos: input.pos, tri: input.tri, options } satisfies Init);
            pool.push(w);
        }
        const ask = (k: number, jobs: ChartJob[]): Promise<ChartAnswer[]> => new Promise((resolve, reject) => {
            if (failed) { reject(failed); return; }
            const s = seq++;
            waiting.set(s, { resolve, reject });
            pool[k].postMessage({ type: 'jobs', seq: s, jobs: jobs.map(toWire) } satisfies Jobs);
        });
        for (let r = steps.next(); ;) {
            if (r.done) return r.value;
            const jobs = r.value;
            // Share j of the batch is every (n + 1)th job from j; the page keeps share 0, the job it waits on first.
            const shares = Math.min(n + 1, jobs.length);
            const pending: Promise<ChartAnswer[]>[] = [];
            for (let j = 1; j < shares; j++) pending.push(ask(j - 1, jobs.filter((_, i) => i % shares === j)));
            const mine = jobs.filter((_, i) => i % shares === 0).map(local);
            const theirs = await Promise.all(pending);
            const answers: ChartAnswer[] = new Array(jobs.length);
            mine.forEach((a, i) => { answers[i * shares] = a; });
            theirs.forEach((as, j) => as.forEach((a, i) => { answers[i * shares + j + 1] = a; }));
            r = steps.next(answers);
        }
    } finally {
        for (const w of pool) { w.onmessage = null; void w.terminate(); }
    }
}
