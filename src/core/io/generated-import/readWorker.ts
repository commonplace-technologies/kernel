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
import type { ReadProgress, ReadSignal } from './readControl';

/**
 * What a reader needs of a worker: a browser `Worker` (or a Node
 * `worker_threads` worker behind the same four members) is one.
 * @internal
 */
export interface ReadWorkerLike {
    postMessage(message: unknown): void;
    terminate(): unknown;
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror?: ((event: unknown) => void) | null;
}

/**
 * The workers a read may use: `create` makes one that runs the package's
 * read server (`serveStepReads`, `serveIfcReads`, `serveStlReads`), and
 * `count` is how many it may make.
 * @internal
 */
export interface ReadWorkers {
    count: number;
    create: () => ReadWorkerLike;
}

/**
 * What the worker side sees of its global scope.
 * @internal
 */
export interface ReadWorkerScope {
    postMessage(message: unknown): void;
    onmessage: ((event: { data: unknown }) => void) | null;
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
 * One reader a worker serves: the reader, called with its options and the callbacks the asker gave.
 * @internal
 */
export type ServedReader = (
    bytes: Uint8Array,
    options: Record<string, unknown> & { onProgress?: (p: ReadProgress) => void; onBody?: (...args: unknown[]) => void },
) => Promise<unknown>;

type Ask = { id: number; reader: string; bytes: Uint8Array; options: Record<string, unknown>; progress: boolean; bodies: boolean };
type Answer =
    | { id: number; type: 'progress'; progress: ReadProgress }
    | { id: number; type: 'body'; args: unknown[] }
    | { id: number; type: 'done'; result: unknown }
    | { id: number; type: 'error'; name: string; message: string };

/** Turns meshes and coded classes into plain data, each mesh sent whole once. */
function encoder(codecs: readonly ReadCodec[]): (value: unknown) => unknown {
    const sent = new Map<HalfEdgeMesh, number>();
    const encode = (v: unknown): unknown => {
        if (v instanceof HalfEdgeMesh) {
            const n = sent.get(v);
            if (n !== undefined) return { $mesh: n };
            sent.set(v, sent.size);
            return { $mesh: sent.size - 1, json: meshToJSON(v) };
        }
        if (Array.isArray(v)) return v.map(encode);
        if (v === null || typeof v !== 'object') return v;
        const codec = codecs.find((c) => c.is(v));
        if (codec) return { $codec: codec.tag, parts: codec.toParts(v) };
        if (Object.getPrototypeOf(v) !== Object.prototype) return v;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) out[k] = encode(x);
        return out;
    };
    return encode;
}

/** {@link encoder} undone: each mesh built once, and the same object wherever it is named again. */
function decoder(codecs: readonly ReadCodec[]): (value: unknown) => unknown {
    const meshes = new Map<number, HalfEdgeMesh>();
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
        if (typeof o.$codec === 'string') {
            const codec = codecs.find((c) => c.tag === o.$codec);
            if (!codec) throw new Error(`read worker: no codec for ${o.$codec}`);
            return codec.fromParts(o.parts);
        }
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(o)) out[k] = decode(x);
        return out;
    };
    return decode;
}

/** The path of the first function in `v`, if any. */
function functionIn(v: unknown, at: string): string | undefined {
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
    scope.onmessage = (event) => {
        const ask = event.data as Ask;
        const post = (answer: Answer) => scope.postMessage(answer);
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
                });
                post({ id: ask.id, type: 'done', result: encode(result) });
            } catch (e) {
                post({ id: ask.id, type: 'error', name: e instanceof Error ? e.name : 'Error', message: e instanceof Error ? e.message : String(e) });
            }
        })();
    };
}

/**
 * Run `reader` on a worker `workers` makes, with `options` (functions and
 * `workers` left out) and the asker's callbacks fed from the worker's
 * posts. The signal ends the worker at once and rejects with its reason.
 * The worker ends with the read. One worker serves the read whatever
 * `count` allows; spreading a read over several is still to come.
 * @internal
 */
export function readOnWorker<R>(
    workers: ReadWorkers, reader: string, bytes: Uint8Array,
    options: { signal?: ReadSignal; onProgress?: (p: ReadProgress) => void; onBody?: (...args: never[]) => void; workers?: ReadWorkers },
    codecs: readonly ReadCodec[] = [],
): Promise<R> {
    const { signal, onProgress, onBody, workers: _, ...plain } = options as typeof options & Record<string, unknown>;
    if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
    const fn = functionIn(plain, 'options');
    if (fn) return Promise.reject(new TypeError(`${fn} is a function, and a function cannot cross to a read worker: read without \`workers\` to use it`));
    const worker = workers.create();
    const decode = decoder(codecs);
    return new Promise<R>((resolve, reject) => {
        let ended = false;
        const end = (then: () => void) => {
            if (ended) return;
            ended = true;
            signal?.removeEventListener?.('abort', onAbort);
            worker.onmessage = null;
            void worker.terminate();
            then();
        };
        const onAbort = () => end(() => reject(signal?.reason ?? abortError()));
        signal?.addEventListener?.('abort', onAbort);
        worker.onmessage = (event) => {
            if (signal?.aborted) { onAbort(); return; }
            const answer = event.data as Answer;
            try {
                if (answer.type === 'progress') onProgress?.(answer.progress);
                else if (answer.type === 'body') (onBody as ((...args: unknown[]) => void) | undefined)?.(...answer.args.map(decode));
                else if (answer.type === 'done') { const result = decode(answer.result) as R; end(() => resolve(result)); }
                else {
                    const e = new Error(answer.message);
                    e.name = answer.name;
                    end(() => reject(e));
                }
            } catch (e) {
                end(() => reject(e));
            }
        };
        worker.onerror = (event) => end(() => reject(new Error(`read worker failed: ${event instanceof Error ? event.message : String((event as { message?: unknown })?.message ?? event)}`)));
        const ask: Ask = { id: 1, reader, bytes, options: plain, progress: !!onProgress, bodies: !!onBody };
        worker.postMessage(ask);
    });
}
