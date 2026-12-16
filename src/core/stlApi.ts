/**
 * The STL package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It writes kernel bodies as STL, and
 * reads an STL file (binary or ASCII) into kernel bodies whose faces lie on exact planes, cylinders,
 * cones, spheres and tori fitted to the file's triangles; a part no
 * surface fits comes in as its triangles. The bodies are the kernel
 * package's `HalfEdgeMesh`. The host's own import does not load this file.
 */
import { readOnWorker, serveReadsOn, type ReadWorkerLike as ReadWorkerLikeImpl, type ReadWorkers as ReadWorkersImpl, type ReadWorkerScope as ReadWorkerScopeImpl } from './io/generated-import/readWorker';
import {
    readStlBodies,
    type StlFitReport as StlFitReportImpl,
    type StlReadOptions as StlReadOptionsImpl,
    type StlReadResult as StlReadResultImpl,
} from './io/stl/stlRead';
import {
    writeStlBodies,
    type StlWriteOptions as StlWriteOptionsImpl,
    type StlWriteResult as StlWriteResultImpl,
} from './io/stl/stlWrite';
import type { Body } from './kernelShapes';

/**
 * How `readStl` reads: the unit the file's numbers are in (STL states
 * none; millimeters when left out), how far a corner may lie from the
 * surface fitted to it (in that unit; by default a millionth of the
 * mesh's size, never less than the file's own float32 rounding), `fit:
 * false` to bring the triangles in as they are, and the body's name when
 * the file gives none. `signal`, `onProgress` and `onBody` watch and stop
 * a long read as `readStep`'s options do (stages `'parse'`, `'fit'`,
 * `'build'`), and `workers` runs it on a worker; the bodies come to `onBody` once all are built, since a
 * fitted body the model checker refuses is built again from its triangles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlReadOptions = StlReadOptionsImpl;

/**
 * What the fitter found: the file's triangles, connected pieces and how
 * many are closed, the faces it made by surface, the pieces it brought in
 * as triangles and why, the farthest it moved a corner onto its surfaces,
 * the built bodies' flat and curved faces, and the fitted model as a STEP
 * file.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlFitReport = StlFitReportImpl;

/**
 * What `readStl` read (`ok`, with the bodies in meters, their placements,
 * the unit and tolerance it read at, and the fitter's report), or why
 * nothing was built (`code`, `message`). `ledger` says in sentences what
 * was kept, changed and left out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlReadResult = StlReadResultImpl;

/**
 * Read an STL file (binary or ASCII) into kernel bodies. The triangles are
 * split into regions, each fitted with a plane, cylinder, cone, sphere or
 * torus; the regions become a B-rep with exact edges (lines, circles,
 * ellipses, and B-spline curves where two fitted surfaces cross in no
 * conic), which the kernel checks as it checks a STEP file's. A piece the
 * fitter or the checks refuse comes in as its own triangles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readStl(bytes: Uint8Array, options: StlReadOptions = {}): Promise<StlReadResult> {
    if (options.workers) return readOnWorker(options.workers, 'stl', bytes, options);
    return readStlBodies(bytes, options);
}

/**
 * Serve `readStl` on a worker (see `Workers`).
 * Run in a worker script, it answers the reads the `readStl` settings'
 * `workers` send it: one script, `serveStlReads()` and nothing else, and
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
export function serveStlReads(scope: ReadWorkerScopeImpl = globalThis as unknown as ReadWorkerScopeImpl): void {
    serveReadsOn(scope, { stl: (bytes, options) => readStlBodies(bytes, options) });
}

/**
 * Workers a call may share its work with (the `workers` setting of the
 * readers and of `paperFit`): `create` makes a worker whose script calls
 * the package's server (`serveStlReads`, `servePaperFits` and their kin),
 * and `count` is how many it may make. A read keeps the page live through
 * the whole read, parse included, and a cancel ends the workers at once.
 * An IFC read is spread over up to `count` workers, each parsing the file
 * and building and cutting its share of the elements; a STEP or STL read
 * runs on one; `paperFit` shares its chart fits among all of them. Every
 * other option must cross to the worker, so a function among them (an
 * `IfcSelect`'s `where`) is refused there.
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
 * Where a worker's server listens and answers (`serveStepReads`,
 * `servePaperFits` and their kin): a worker's global scope is one.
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
 * How `writeStl` writes: the unit the file's numbers are in (millimeters
 * when left out), ASCII in place of binary, how far a triangle may lie
 * from a curved face (in that unit; by default each face's own size sets
 * it, as the kernel draws it), and the name in the file's header.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlWriteOptions = StlWriteOptionsImpl;

/**
 * The old name of `Body` here: a body to write, its mesh in meters, and
 * optionally where it stands.
 *
 * @deprecated Use `Body`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlWriteBody = Body;

/**
 * The file `writeStl` wrote (`bytes`), its triangle count, and how many
 * faces gave no triangles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StlWriteResult = StlWriteResultImpl;

/**
 * Write kernel bodies as an STL file: every face's triangles, a curved
 * face's within the chord tolerance of its surface. STL keeps triangles
 * only, so the exact surfaces, the edges and the faces' names are not in
 * the file.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeStl(bodies: readonly Body[], options: StlWriteOptions = {}): StlWriteResult {
    return writeStlBodies(bodies, options);
}
