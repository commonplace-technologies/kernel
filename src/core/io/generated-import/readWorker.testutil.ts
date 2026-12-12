/**
 * A worker in the same thread for the read-worker tests: each message is
 * structured-cloned, as `postMessage` clones it, and delivered on a later
 * turn; `terminate` drops everything after it.
 */
import type { ReadWorkerLike, ReadWorkerScope } from './readWorker';

/**
 * A worker and its scope, `serve` installing the read server on the scope.
 * @internal
 */
export function sameThreadWorker(serve: (scope: ReadWorkerScope) => void): { worker: ReadWorkerLike; terminated: () => boolean } {
    let ended = false;
    const later = (f: () => void) => setTimeout(() => { if (!ended) f(); }, 0);
    const scope: ReadWorkerScope = {
        onmessage: null,
        postMessage: (m) => { const c = structuredClone(m); later(() => worker.onmessage?.({ data: c })); },
    };
    const worker: ReadWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage: (m) => { const c = structuredClone(m); later(() => scope.onmessage?.({ data: c })); },
        terminate: () => { ended = true; },
    };
    serve(scope);
    return { worker, terminated: () => ended };
}
