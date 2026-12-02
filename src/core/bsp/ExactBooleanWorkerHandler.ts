/**
 * ADR-118 — the exact Boolean's job handler, run in a Web Worker
 * (`exact-boolean.worker.ts`, which only wires it to `onmessage`) or, where
 * there is no `Worker`, on the calling thread. Kept apart from the worker
 * file so importing it never takes over a host's own worker's
 * `onmessage` (the kernel entry imports it statically).
 *
 * The exact Boolean in a Web Worker, so Bake and Solidify commit
 * the BSP result at once and the exact result replaces it when it arrives,
 * without the seconds of the imprint and classification on the main
 * thread. One message in ({@link ExactBooleanWorkerIn}), one out
 * ({@link ExactBooleanWorkerOut}); the worker keeps nothing between jobs
 * but the loaded solvers. The main-thread side is
 * `ExactBooleanWorkerBridge.ts`.
 *
 * The result travels as UTF-8 JSON in an `ArrayBuffer` that is
 * transferred, not copied: the main thread then only decodes and parses
 * it (`JSON.parse` of a string is cheaper than the structured-clone
 * deserialization of the same object graph).
 * @internal
 */
// The edit lane (its first-paint rule, Tier 1): registered before any edit here.
import '../half-edge/registerEditLane';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import { loadPinchedLoops } from '../half-edge/PinchedLoopsCore';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
// A worker is built as one IIFE file and cannot split off a lazy chunk, so
// the modules the loaders above import are put in its graph statically,
// as host code does.
import '../half-edge/RadialRing';
import '../half-edge/RadialEdgeOps';
import '../half-edge/PinchedLoops';
// Lazy elsewhere, reached from the engine's graph here (the commit imprint
// through its loader, the live re-fit through the scene graph's runner).
import '../half-edge/CommitImprint';
import '../math/FaceFaceIntersection';
import '../scene/LiveCurvedRefit';
import { applyExactTopologyState, type ExactTopologyState } from '../half-edge/ExactTopologyState';
import { exactBooleanFromJSON, type ExactBooleanJob, type ExactBooleanJobResult } from './ExactBoolean';

/**
 * A job for the worker.
 * @internal
 */
export interface ExactBooleanWorkerIn {
    id: number;
    job: ExactBooleanJob;
    /** The main thread's ADR-083 state (weld and flag), applied before the job. */
    topology?: ExactTopologyState;
}

/**
 * The worker's answer. `bytes` is the {@link ExactBooleanJobResult} as
 * UTF-8 JSON (transferred); `result` is the same object, used where there
 * is no `TextEncoder` (never in a browser).
 * @internal
 */
export type ExactBooleanWorkerOut =
    | { id: number; ok: true; bytes: ArrayBuffer; ms: number }
    | { id: number; ok: true; result: ExactBooleanJobResult; ms: number }
    | { id: number; ok: false; reason: string };

/**
 * Everything the exact engine reads lazily: the face-face and curve-face
 * solvers, the developed-arc and host-patch evaluators (one chunk), the
 * radial-edge operations, validator rule 32 and the face areas.
 * @internal
 */
export async function loadExactBooleanSolvers(): Promise<void> {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadFaceIntersectionSolver(), loadCurveIntersectionSolver(),
        loadRadialRing(), loadPinchedLoops(), loadFaceArea(),
    ]);
}

/**
 * The message handler, testable without the Worker API. Never throws.
 * @internal
 */
export async function handleExactBooleanMessage(msg: ExactBooleanWorkerIn): Promise<ExactBooleanWorkerOut> {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
        await loadExactBooleanSolvers();
        // Decide topology as the main thread does (ADR-083).
        if (msg.topology) applyExactTopologyState(msg.topology);
        const result = exactBooleanFromJSON(msg.job);
        const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        if (typeof TextEncoder === 'undefined') return { id: msg.id, ok: true, result, ms };
        const bytes = new TextEncoder().encode(JSON.stringify(result));
        return { id: msg.id, ok: true, bytes: bytes.buffer as ArrayBuffer, ms };
    } catch (err) {
        return { id: msg.id, ok: false, reason: `worker-threw: ${err instanceof Error ? err.message : String(err)}` };
    }
}
