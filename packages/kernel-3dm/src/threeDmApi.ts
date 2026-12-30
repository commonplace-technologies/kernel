/**
 * The 3DM package's surface: the names the package exports, declared here
 * under the names it gives them. It reads a Rhino `.3dm` file into kernel
 * bodies; the bodies are the kernel package's `HalfEdgeMesh`.
 */
import { writeThreeDmBodies, type ThreeDmWriteOptions, type ThreeDmWriteResult } from './threeDmWrite';
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { readOnWorker, serveReadsOn, type WorkerScope } from '@commonplace-technologies/kernel/step-support';
import type { ThreeDmCounts } from './rhino3dmReader';
import { readThreeDmBodies, type ThreeDmReadControl, type ThreeDmReadResult } from './threeDmRead';

/**
 * How `read3dm` reads a long file: `signal` stops it between steps (the
 * promise rejects with the signal's reason); `onProgress` hears where it
 * stands (stages `'parse'` and `'build'`); `onBody` gets each body, with
 * where it stands, as soon as it is final, before the read ends; and
 * `workers` runs the read on a worker (see `Workers`). The result is the
 * same with or without them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Read3dmOptions = ThreeDmReadControl;

/**
 * How the file's faces came in: Brep faces read, those held exactly (flat,
 * and curved as NURBS faces, in shells or standing free), those brought in
 * as facets (from the file's render mesh, or sampled here) with the first
 * reason each was not held exactly, and the mesh objects' faces.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Read3dmStats = ThreeDmCounts;

/**
 * What `read3dm` read (`ok`, with the bodies in meters, where each stands,
 * the file's unit and absolute tolerance, and how its faces came in), or
 * why nothing was built (`code`, `message`). `ledger` says in sentences
 * what was kept, changed and left out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Read3dmResult = ThreeDmReadResult;

/**
 * Read a Rhino `.3dm` file (Rhino 4 to 8) into kernel bodies. Each object
 * is a body; a block is one body placed at each of its instances. Flat
 * faces and NURBS faces of degree up to 11 come in exactly, trimmed or not;
 * a Brep with a face that cannot is brought in as facets, whole, and the
 * `stats` say why. Mesh objects come in as their triangles.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function read3dm(bytes: Uint8Array, options?: Read3dmOptions): Promise<Read3dmResult> {
    if (options?.workers) return readOnWorker(options.workers, '3dm', bytes, options);
    return readThreeDmBodies(bytes, options);
}

/**
 * Serve `read3dm` on a worker (see `Workers`).
 * Run in a worker script, it answers the reads the `read3dm` options'
 * `workers` send it: one script, `serve3dmReads()` and nothing else, and
 * `workers: { count, create: () => new Worker(url, { type: 'module' }) }`
 * on the page, `url` the script's own (your bundler resolves it).
 * `scope` is where it listens and answers: the worker's own global scope
 * unless given (a Node `worker_threads` worker passes one around its
 * `parentPort`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function serve3dmReads(scope: WorkerScope = globalThis as unknown as WorkerScope): void {
    serveReadsOn(scope, { '3dm': (bytes, options) => readThreeDmBodies(bytes, options as ThreeDmReadControl) });
}

/**
 * How `write3dm` writes: the unit the file's lengths are in (millimeters
 * by default).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Write3dmOptions = ThreeDmWriteOptions;

/**
 * What `write3dm` wrote: the file, and a ledger of what went in exactly,
 * what was fitted and what was left out, the same record the readers
 * return.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Write3dmResult = ThreeDmWriteResult;

/**
 * Write placed models as a Rhino `.3dm` file (Rhino 8). Each is a model
 * in meters and, optionally, where it stands (a column-major 4×4 matrix;
 * the origin when left out). Each model is one Brep, on the exact
 * surfaces and curves the STEP writer writes (a triangle mesh read in
 * goes back out as a mesh); a face on a curved surface carries its
 * boundary in the surface's own parameters, found within the file's
 * tolerance.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function write3dm(bodies: readonly PlacedModel[], options: Write3dmOptions = {}): Promise<Write3dmResult> {
    return writeThreeDmBodies(bodies, options);
}
