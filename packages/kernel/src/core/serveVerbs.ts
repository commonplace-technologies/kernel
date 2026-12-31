/**
 * The worker side of the verbs' `workers` option.
 */
import { unite } from './kernelApi';
import { serveVerbsOn } from './verbs/VerbWorker';
import type { WorkerScope } from './workerApi';

/**
 * Serve verbs on a worker: the script of the worker a verb's `workers`
 * option makes calls this once, and each verb sent to it runs there, on
 * the copy of the model it was sent with. Loads the kernel first. One
 * worker can serve the readers too (`serveStlReads` and its kin).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function serveVerbs(scope: WorkerScope = globalThis as unknown as WorkerScope): void {
    // Each public verb notes itself for a worker as the verbs' module
    // loads; naming one here keeps that module in a bundle of this alone.
    if (typeof unite !== 'function') throw new Error('serveVerbs: the verbs did not load');
    serveVerbsOn(scope);
}
