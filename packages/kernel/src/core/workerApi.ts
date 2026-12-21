/**
 * The worker types of the reader packages' 0.1 surface: the STEP, IFC and
 * STL packages each export them, declared once here under the names they
 * give them. A kernel member, so the packages share one declaration
 * through the kernel's `./step-support` entry instead of each carrying it.
 */
import type { ReadWorkerLike as ReadWorkerLikeImpl, ReadWorkers as ReadWorkersImpl, ReadWorkerScope as ReadWorkerScopeImpl } from './io/generated-import/readWorker';

/**
 * Workers a call may share its work with (the readers' `workers`
 * setting): `create` makes a worker whose script calls the package's
 * server (`serveStlReads` and its kin), and `count` is how many it may
 * make. A read keeps the page live through the whole read, parse
 * included, and a cancel ends the workers at once. An IFC read is spread
 * over up to `count` workers, each parsing the file and building and
 * cutting its share of the elements; a STEP or STL read runs on one.
 * Every other option must cross to the worker, so a function among them
 * (an `IfcSelect`'s `where`) is refused there.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Workers = ReadWorkersImpl;

/**
 * What a call needs of a worker: a browser `Worker` is one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type WorkerLike = ReadWorkerLikeImpl;

/**
 * Where a worker's server listens and answers (`serveStepReads` and
 * its kin): a worker's global scope is one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type WorkerScope = ReadWorkerScopeImpl;

/**
 * The earlier name of `Workers`.
 *
 * @deprecated Use `Workers`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadWorkers = Workers;

/**
 * The earlier name of `WorkerLike`.
 *
 * @deprecated Use `WorkerLike`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadWorkerLike = WorkerLike;

/**
 * The earlier name of `WorkerScope`.
 *
 * @deprecated Use `WorkerScope`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadWorkerScope = WorkerScope;
