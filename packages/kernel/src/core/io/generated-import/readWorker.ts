/**
 * A file read run on a worker (the reader settings' `workers`): the page
 * that asks stays live through the whole read, parse included, and a
 * cancel ends the worker at once. The worker side ({@link serveReadsOn})
 * runs the package's own reader and posts back its progress, each body as
 * it is handed over, and the result; the asking side
 * ({@link readOnWorker}) rebuilds them. A mesh crosses once, as its JSON
 * (`meshToJSON`); a later mention of the same mesh crosses as its number.
 * @internal
 */
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { meshFromJSON, meshToJSON } from '../../half-edge/HalfEdgeMeshIO';
import { loadKernel } from '../../kernelLoad';
import { isModel, meshOf } from '../../half-edge/ModelTable';
import { modelOf } from '../../Model';
import type { ReadProgress, ReadSignal } from './readControl';
import { maxOf } from '../../lists';

/**
 * What a reader needs of a worker: a browser `Worker` (or a Node
 * `worker_threads` worker behind the same four members) is one.
 * @internal
 */
export interface ReadWorkerLike {
    /** Send a message to the worker. */
    postMessage(message: unknown): void;
    /** Stop the worker at once. */
    terminate(): unknown;
    /** Called with each message the worker sends back. */
    onmessage: ((event: {
        /** The message. */
        readonly data: unknown;
    }) => void) | null;
    /** Called when the worker fails. */
    onerror?: ((event: unknown) => void) | null;
}

/**
 * The workers a read may use: `create` makes one that runs the package's
 * read server (`serveStepReads`, `serveIfcReads`, `serveStlReads`), and
 * `count` is how many it may make.
 * @internal
 */
export interface ReadWorkers {
    /** How many workers a read may make. */
    readonly count: number;
    /** Make one worker that runs the package's read server. */
    create: () => ReadWorkerLike;
}

/**
 * Where the worker side listens and answers: its global scope.
 * @internal
 */
export interface ReadWorkerScope {
    /** Send a message back to the page that asked. */
    postMessage(message: unknown): void;
    /** Called with each message from the page that asked. */
    onmessage: ((event: {
        /** The message. */
        readonly data: unknown;
    }) => void) | null;
}

/**
 * A value of a class the mesh codec does not know, sent as its parts and built again from them.
 * @internal
 */
export interface ReadCodec {
    tag: string;
    is(value: unknown): boolean;
    toParts(value: unknown): unknown;
    fromParts(parts: unknown): unknown;
}

/**
 * One worker's share of a read spread over several: which share of how
 * many, and a way to ask the asker for what only every share together
 * knows (`exchange` answers once the asker has it).
 * @internal
 */
export interface ReadShare {
    index: number;
    of: number;
    exchange: (kind: string, value: unknown) => Promise<unknown>;
}

/**
 * One reader a worker serves: the reader, called with its options and the
 * callbacks the asker gave, and its share when the read is spread.
 * @internal
 */
export type ServedReader = (
    bytes: Uint8Array,
    options: Record<string, unknown> & { onProgress?: (p: ReadProgress) => void; onBody?: (...args: unknown[]) => void },
    share?: ReadShare,
) => Promise<unknown>;

type Ask = { id: number; reader: string; bytes: Uint8Array; options: Record<string, unknown>; progress: boolean; bodies: boolean; share?: { index: number; of: number } };
type Reply = { id: number; type: 'reply'; seq: number; value: unknown };
type Answer =
    | { id: number; type: 'progress'; progress: ReadProgress }
    | { id: number; type: 'body'; args: unknown[] }
    | { id: number; type: 'exchange'; seq: number; kind: string; value: unknown }
    | { id: number; type: 'done'; result: unknown }
    | { id: number; type: 'error'; name: string; message: string };

/**
 * Turns meshes and coded classes into plain data, each mesh sent whole once.
 * @internal
 */
export function encoder(codecs: readonly ReadCodec[]): (value: unknown) => unknown {
    const sent = new Map<HalfEdgeMesh, number>();
    const objects = new Map<object, number>();
    const encode = (v: unknown): unknown => {
        if (v instanceof HalfEdgeMesh) {
            const n = sent.get(v);
            if (n !== undefined) return { $mesh: n };
            sent.set(v, sent.size);
            return { $mesh: sent.size - 1, json: meshToJSON(v) };
        }
        // A model crosses as its mesh, and is the same model's handle on the other side.
        if (isModel(v)) return { $model: encode(meshOf(v)) };
        if (Array.isArray(v)) return v.map(encode);
        if (v === null || typeof v !== 'object') return v;
        const codec = codecs.find((c) => c.is(v));
        if (codec) return { $codec: codec.tag, parts: codec.toParts(v) };
        if (Object.getPrototypeOf(v) !== Object.prototype) return v;
        // An object named again (an element handed over, then listed in the result) is the same object on the other side.
        const n = objects.get(v);
        if (n !== undefined) return { $ref: n };
        const id = objects.size;
        objects.set(v, id);
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) out[k] = encode(x);
        return { $obj: id, v: out };
    };
    return encode;
}

/**
 * {@link encoder} undone: each mesh built once, and the same object wherever it is named again.
 * @internal
 */
export function decoder(codecs: readonly ReadCodec[]): (value: unknown) => unknown {
    const meshes = new Map<number, HalfEdgeMesh>();
    const objects = new Map<number, Record<string, unknown>>();
    const decode = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(decode);
        if (v === null || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return v;
        const o = v as Record<string, unknown>;
        if (typeof o.$mesh === 'number') {
            let mesh = meshes.get(o.$mesh);
            if (!mesh) {
                mesh = new HalfEdgeMesh();
                meshFromJSON(mesh, o.json);
                meshes.set(o.$mesh, mesh);
            }
            return mesh;
        }
        if (o.$model !== undefined) return modelOf(decode(o.$model) as HalfEdgeMesh);
        if (typeof o.$codec === 'string') {
            const codec = codecs.find((c) => c.tag === o.$codec);
            if (!codec) throw new Error(`read worker: no codec for ${o.$codec}`);
            return codec.fromParts(o.parts);
        }
        if (typeof o.$ref === 'number') return objects.get(o.$ref);
        const out: Record<string, unknown> = {};
        if (typeof o.$obj === 'number') objects.set(o.$obj, out);
        for (const [k, x] of Object.entries(typeof o.$obj === 'number' ? o.v as object : o)) out[k] = decode(x);
        return out;
    };
    return decode;
}

/**
 * The path of the first function in `v`, if any.
 * @internal
 */
export function functionIn(v: unknown, at: string): string | undefined {
    if (typeof v === 'function') return at;
    if (v === null || typeof v !== 'object') return undefined;
    for (const [k, x] of Object.entries(v)) {
        const found = functionIn(x, `${at}.${k}`);
        if (found) return found;
    }
    return undefined;
}

/** What an abort rejects with when its signal names no reason. */
function abortError(): Error {
    const e = new Error('The read was stopped.');
    e.name = 'AbortError';
    return e;
}

/**
 * Serve reads on a worker's scope: load the kernel, then answer each ask
 * with the reader it names, posting progress and bodies as they come when
 * the asker listens for them.
 * @internal
 */
export function serveReadsOn(scope: ReadWorkerScope, readers: Record<string, ServedReader>, codecs: readonly ReadCodec[] = []): void {
    const loaded = loadKernel();
    const waiting = new Map<number, (value: unknown) => void>();
    let seq = 0;
    scope.onmessage = (event) => {
        const data = event.data as Ask | Reply;
        if ('type' in data) { waiting.get(data.seq)?.(data.value); waiting.delete(data.seq); return; }
        const ask = data;
        const post = (answer: Answer) => scope.postMessage(answer);
        const share: ReadShare | undefined = ask.share && {
            ...ask.share,
            exchange: (kind, value) => new Promise((resolve) => { const n = seq++; waiting.set(n, resolve); post({ id: ask.id, type: 'exchange', seq: n, kind, value }); }),
        };
        void (async () => {
            try {
                await loaded;
                const read = readers[ask.reader];
                if (!read) throw new Error(`read worker: no reader "${ask.reader}"`);
                const encode = encoder(codecs);
                const result = await read(ask.bytes, {
                    ...ask.options,
                    ...(ask.progress ? { onProgress: (progress: ReadProgress) => post({ id: ask.id, type: 'progress', progress }) } : {}),
                    ...(ask.bodies ? { onBody: (...args: unknown[]) => post({ id: ask.id, type: 'body', args: args.map(encode) }) } : {}),
                }, share);
                post({ id: ask.id, type: 'done', result: encode(result) });
            } catch (e) {
                post({ id: ask.id, type: 'error', name: e instanceof Error ? e.name : 'Error', message: e instanceof Error ? e.message : String(e) });
            }
        })();
    };
}

/**
 * How a reader that can spread one read over several workers joins their
 * shares: `optionsFor` the options share `index` reads with (the first
 * keeps all of them), `partOf` what of a share's result the first share
 * asks for (`exchange('parts')`, the other shares' parts in order), and
 * `join` the shares' results, the first share's first.
 * @internal
 */
export interface ReadSpread<R> {
    optionsFor: (index: number, options: Record<string, unknown>) => Record<string, unknown>;
    partOf: (result: unknown) => unknown;
    join: (results: unknown[]) => R;
}

/**
 * Run `reader` on workers `workers` makes, with `options` (functions and
 * `workers` left out) and the asker's callbacks fed from the workers'
 * posts. One worker serves the read unless `spread` says how to join
 * shares, when up to `count` do, each its share: an `exchange('largest',
 * n)` is answered with the largest `n` of every share, and the first
 * share's `exchange('parts')` with the others' parts once they are done.
 * Progress adds up the shares' counts. The signal ends every worker at
 * once and rejects with its reason; the workers end with the read.
 * @internal
 */
export function readOnWorker<R>(
    workers: ReadWorkers, reader: string, bytes: Uint8Array,
    options: { signal?: ReadSignal; onProgress?: (p: ReadProgress) => void; onBody?: (...args: never[]) => void; workers?: ReadWorkers },
    codecs: readonly ReadCodec[] = [], spread?: ReadSpread<R>,
): Promise<R> {
    const { signal, onProgress, onBody, workers: _, ...plain } = options as typeof options & Record<string, unknown>;
    if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
    const fn = functionIn(plain, 'options');
    if (fn) return Promise.reject(new TypeError(`${fn} is a function, and a function cannot cross to a read worker: read without \`workers\` to use it`));
    const n = spread ? Math.max(1, Math.floor(workers.count)) : 1;
    const pool = Array.from({ length: n }, () => workers.create());
    const decoders = pool.map(() => decoder(codecs));
    // Filled, not sparse: `every` and `some` skip the holes of a sparse array.
    const results: unknown[] = new Array(n).fill(undefined);
    let done = 0;
    const progress = new Map<string, { done: number; total: number }[]>();
    const largest: ({ value: number; seq: number } | undefined)[] = new Array(n).fill(undefined);
    let partsAsk: number | undefined;
    return new Promise<R>((resolve, reject) => {
        let ended = false;
        const end = (then: () => void) => {
            if (ended) return;
            ended = true;
            signal?.removeEventListener?.('abort', onAbort);
            for (const w of pool) { w.onmessage = null; void w.terminate(); }
            then();
        };
        const onAbort = () => end(() => reject(signal?.reason ?? abortError()));
        signal?.addEventListener?.('abort', onAbort);
        const reply = (k: number, seq: number, value: unknown) => pool[k].postMessage({ id: 1, type: 'reply', seq, value } satisfies Reply);
        const sendParts = () => {
            if (partsAsk === undefined || results.slice(1).some((r) => r === undefined)) return;
            reply(0, partsAsk, results.slice(1).map((r) => spread!.partOf(r)));
            partsAsk = undefined;
        };
        pool.forEach((worker, k) => {
            worker.onmessage = (event) => {
                if (ended) return;
                if (signal?.aborted) { onAbort(); return; }
                const answer = event.data as Answer;
                try {
                    if (answer.type === 'progress') {
                        const p = answer.progress;
                        const per = progress.get(p.stage) ?? new Array(n).fill(undefined);
                        per[k] = { done: p.done, total: p.total };
                        progress.set(p.stage, per);
                        const known = per.filter(Boolean);
                        onProgress?.({ stage: p.stage, done: known.reduce((a, x) => a + x.done, 0), total: known.reduce((a, x) => a + x.total, 0) });
                    } else if (answer.type === 'body') {
                        (onBody as ((...args: unknown[]) => void) | undefined)?.(...answer.args.map(decoders[k])); // spread-bounded: the arguments of one onBody call, as many as its own parameters
                    } else if (answer.type === 'exchange') {
                        if (answer.kind === 'largest') {
                            largest[k] = { value: answer.value as number, seq: answer.seq };
                            if (largest.every((x) => x !== undefined)) {
                                const max = maxOf(largest.map((x) => x!.value));
                                largest.forEach((x, j) => reply(j, x!.seq, max));
                            }
                        } else if (answer.kind === 'parts' && k === 0) {
                            partsAsk = answer.seq;
                            sendParts();
                        } else throw new Error(`read worker: no exchange "${answer.kind}"`);
                    } else if (answer.type === 'done') {
                        results[k] = decoders[k](answer.result);
                        done++;
                        if (done === n) {
                            const result = spread ? spread.join(results) : results[0] as R;
                            end(() => resolve(result));
                        } else sendParts();
                    } else {
                        const e = new Error(answer.message);
                        e.name = answer.name;
                        end(() => reject(e));
                    }
                } catch (e) {
                    end(() => reject(e));
                }
            };
            worker.onerror = (event) => end(() => reject(new Error(`read worker failed: ${event instanceof Error ? event.message : String((event as { message?: unknown })?.message ?? event)}`)));
            const opts = spread && n > 1 ? spread.optionsFor(k, plain) : plain;
            const ask: Ask = { id: 1, reader, bytes, options: opts, progress: !!onProgress, bodies: !!onBody, ...(spread && n > 1 ? { share: { index: k, of: n } } : {}) };
            worker.postMessage(ask);
        });
    });
}
