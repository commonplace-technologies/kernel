/**
 * The STEP package's 0.1 surface (ADR-132; plan 132 step 6): the names the
 * package exports, declared here under the names it gives them. It reads
 * a STEP file into kernel bodies and writes kernel bodies as STEP; the
 * bodies are the kernel package's `HalfEdgeMesh`. The host's own import
 * and export do not load this file.
 */
import { Matrix4 } from './math/linear';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import {
    readStepBodies,
    type StepBodiesResult as StepBodiesResultImpl,
    type StepBody as StepBodyImpl,
    type StepBodyPlacement as StepBodyPlacementImpl,
    type StepReadControl,
} from './io/generated-import/stepBodies';
import type { ReadProgress as ReadProgressImpl } from './io/generated-import/readControl';
import { exportPlacements, type StepExportSummary, type StepSchema, type StepUnits } from './io/step/StepExporter';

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
    return readStepBodies(bytes, options);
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
 * about every 16 ms. The result is the same with or without them.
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
    name?: string;
    author?: string;
    timestamp?: Date;
    schema?: StepSchema;
    units?: StepUnits;
}

/**
 * What `writeStep` wrote: the file's text, and a summary (solids and
 * sheets, faces and edges written exactly, fitted or left out, the
 * tolerance stated).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StepWriteResult {
    text: string;
    summary: StepExportSummary;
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
    bodies: ReadonlyArray<{ mesh: HalfEdgeMesh; matrix?: ArrayLike<number> }>,
    options: StepWriteOptions = {},
): StepWriteResult {
    const placements = bodies.map((b) => ({ mesh: b.mesh, world: b.matrix ? new Matrix4().fromArray(b.matrix) : new Matrix4() }));
    return exportPlacements(placements, {
        projectName: options.name ?? 'Model',
        author: options.author ?? '',
        timestamp: options.timestamp ?? new Date(),
        schema: options.schema,
        units: options.units,
        structure: 'flat',
    });
}
