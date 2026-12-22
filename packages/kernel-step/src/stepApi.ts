/**
 * The STEP package's 0.1 surface (ADR-132; plan 132 step 6): the names the
 * package exports, declared here under the names it gives them. It reads
 * a STEP file into kernel bodies and writes kernel bodies as STEP; the
 * bodies are the kernel package's `HalfEdgeMesh`. The host's own import
 * and export do not load this file.
 */
import { Matrix4 } from '@commonplace-technologies/kernel/step-support';
import {
    readStepBodies,
    type StepBodiesResult as StepBodiesResultImpl,
    type StepBody as StepBodyImpl,
    type StepBodyPlacement as StepBodyPlacementImpl,
    type StepSheet as StepSheetImpl,
    type StepReadControl,
} from '@commonplace-technologies/kernel/step-support';
import type { ReadProgress as ReadProgressImpl } from '@commonplace-technologies/kernel/step-support';
import { readOnWorker, serveReadsOn } from '@commonplace-technologies/kernel/step-support';
import type { WorkerScope } from '@commonplace-technologies/kernel/step-support';
import { exportPlacements, type StepSchema } from './StepExporter';
import type { LengthUnit, PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { placedMesh } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { stepWriteLedger } from './stepWriteLedger';

/**
 * One body read from a STEP file: its mesh, in meters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StepBody = StepBodyImpl;

/**
 * A body read from a STEP file as a sheet-metal part (`StepBody.sheet`):
 * the zero-thickness sheet it folds from, folded as the body is with each
 * crease marked; the material whose plate is the body (thickness, side,
 * inside bend radius, K-factor); the farthest that plate lies from the
 * body, in meters; and the countersinks and engravings cut into it
 * (`features`, which `unfold` lays on the flat pattern).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StepSheet = StepSheetImpl;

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
export function serveStepReads(scope: WorkerScope = globalThis as unknown as WorkerScope): void {
    serveReadsOn(scope, { step: (bytes, options) => readStepBodies(bytes, options) });
}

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
}

/**
 * Write placed models as one STEP part. Each is a model in meters and,
 * optionally, where it stands (a column-major 4×4 matrix; the origin when
 * left out).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeStep(
    bodies: readonly PlacedModel[],
    options: StepWriteOptions = {},
): StepWriteResult {
    const placements = bodies.map((b) => ({ mesh: placedMesh(b), world: b.matrix ? new Matrix4().fromArray(b.matrix) : new Matrix4() }));
    const { text, summary, sourced } = exportPlacements(placements, {
        projectName: options.name ?? 'Model',
        author: options.author ?? '',
        timestamp: options.timestamp ?? new Date(),
        schema: options.schema,
        units: options.units,
        structure: 'flat',
    });
    return { ok: true, text, ledger: stepWriteLedger(summary, sourced) };
}
