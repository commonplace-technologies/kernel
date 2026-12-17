/**
 * The STEP package's 0.1 surface (ADR-132; plan 132 step 6): the names the
 * package exports, declared here under the names it gives them. It reads
 * a STEP file into kernel bodies and writes kernel bodies as STEP; the
 * bodies are the kernel package's `HalfEdgeMesh`. The host's own import
 * and export do not load this file.
 */
import { Matrix4 } from './math/linear';
import {
    readStepBodies,
    type StepBodiesResult as StepBodiesResultImpl,
    type StepBody as StepBodyImpl,
    type StepBodyPlacement as StepBodyPlacementImpl,
    type StepReadControl,
} from './io/generated-import/stepBodies';
import type { ReadProgress as ReadProgressImpl } from './io/generated-import/readControl';
import { readOnWorker, serveReadsOn, type ReadWorkerLike as ReadWorkerLikeImpl, type ReadWorkers as ReadWorkersImpl, type ReadWorkerScope as ReadWorkerScopeImpl } from './io/generated-import/readWorker';
import { exportPlacements, type StepExportSummary, type StepSchema } from './io/step/StepExporter';
import type { Body, LengthUnit } from './kernelShapes';
import type { LedgerEntry } from './io/generated-import/ledger';
import { stepWriteLedger } from './io/writeLedger';

/**
 * One body read from a STEP file: its mesh, in meters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StepBody = StepBodyImpl;

/**
 * Where a body read from a STEP file stands: a column-major 4×4 matrix,
 * its translation in meters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StepBodyPlacement = StepBodyPlacementImpl;

/**
 * What `readStep` read (`ok`, with the bodies, their placements, the file's
 * unit and uncertainty, and its validation properties checked against what
 * was built), or why nothing was built (`code`, `message`). `ledger` says
 * in sentences what was kept, changed and left out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StepReadResult = StepBodiesResultImpl;

/**
 * Read a STEP file (AP203, AP214, AP242) into kernel bodies. A shell that
 * fails its checks comes in as its flat faces; a model that fails them as
 * a whole is refused (`rejected`) and nothing is built.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readStep(bytes: Uint8Array, options?: StepReadOptions): Promise<StepReadResult> {
    if (options?.workers) return readOnWorker(options.workers, 'step', bytes, options);
    return readStepBodies(bytes, options);
}

/**
 * Serve `readStep` on a worker (see `Workers`).
 * Run in a worker script, it answers the reads the `readStep` settings'
 * `workers` send it: one script, `serveStepReads()` and nothing else, and
 * `workers: { count, create: () => new Worker(url, { type: 'module' }) }`
 * on the page, `url` the script's own (your bundler resolves it).
 * It loads the kernel first. `scope` is where it listens and answers:
 * the worker's own global scope unless given (a Node `worker_threads`
 * worker passes one around its `parentPort`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function serveStepReads(scope: ReadWorkerScopeImpl = globalThis as unknown as ReadWorkerScopeImpl): void {
    serveReadsOn(scope, { step: (bytes, options) => readStepBodies(bytes, options) });
}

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


/**
 * Where a read stands: `stage` is `'parse'`, `'build'` or `'check'`, and
 * `done` of `total` counts its steps (definitions, for `'build'`).
 * `done === total` closes a stage.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadProgress = ReadProgressImpl;

/**
 * How `readStep` reads a long file: `signal` stops it between steps (the
 * promise rejects with the signal's reason); `onProgress` hears where it
 * stands, at most about every 100 ms and whenever a stage ends; `onBody`
 * gets each body, with where it stands, as soon as it is final, before
 * the read ends. Given any of them, the read gives the event loop a turn
 * about every 16 ms. `workers` runs the read on a worker (see
 * `Workers`). The result is the same with or without them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StepReadOptions = StepReadControl;

/**
 * How `writeStep` writes: the product's name, the schema (AP242 by
 * default), the unit lengths are written in (meters by default), and the
 * header's author and timestamp (pin the timestamp for a reproducible file).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StepWriteOptions {
    /** The product's name, also written as the file's name. Default `'Model'`. */
    readonly name?: string;
    /** The author written in the header. Default: none. */
    readonly author?: string;
    /** The time written in the header. Default: now. */
    readonly timestamp?: Date;
    /** The schema to write. Default AP242. */
    readonly schema?: StepSchema;
    /** The unit lengths are written in. Default meters. */
    readonly units?: LengthUnit;
}

/**
 * What `writeStep` wrote: the file's text, and a ledger of what went in
 * exactly, what was fitted and what was left out, the same record the
 * readers return.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StepWriteResult {
    /** The file was written. A STEP write always is. */
    readonly ok: true;
    /** The file's text. */
    readonly text: string;
    /** What went into the file exactly, what changed on the way out, and what was left out. */
    readonly ledger: readonly LedgerEntry[];
    /**
     * What was written, and how, in counts.
     * @deprecated Read `ledger`; this field goes in 0.3.0.
     */
    readonly summary: StepExportSummary;
}

/**
 * Write kernel bodies as one STEP part. Each body is a mesh in meters and,
 * optionally, where it stands (a column-major 4×4 matrix; the origin when
 * left out).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeStep(
    bodies: readonly Body[],
    options: StepWriteOptions = {},
): StepWriteResult {
    const placements = bodies.map((b) => ({ mesh: b.mesh, world: b.matrix ? new Matrix4().fromArray(b.matrix) : new Matrix4() }));
    const { text, summary } = exportPlacements(placements, {
        projectName: options.name ?? 'Model',
        author: options.author ?? '',
        timestamp: options.timestamp ?? new Date(),
        schema: options.schema,
        units: options.units,
        structure: 'flat',
    });
    return { ok: true, text, ledger: stepWriteLedger(summary), summary };
}
