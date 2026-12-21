/**
 * PerfInstrumentation — per-subsystem timing histograms.
 *
 * Tiny synchronous wrapper around `performance.now()` that records
 * named subsystem timings into a rolling-window histogram. Polled by
 * the host's performance panel at ~4 Hz; production builds are a no-op via the
 * Vite `import.meta.env.DEV` gate resolved once at module load.
 *
 * Usage:
 *
 *   const result = perfMark('snap.find', () => engine.find(ray));
 *
 * Conventions:
 *   - Name with a `subsystem.method` shape so the panel groups well
 *     (`snap.find`, `command.toJSON`, …).
 *   - Wrap only the *expensive* call, not the surrounding plumbing.
 *   - When the call is the body of an existing memo/effect, prefer
 *     wrapping the inner work, not the React boundary.
 */

const ROLLING_WINDOW = 120;          // samples kept per subsystem for p50/p99
const INVOCATION_WINDOW_MS = 1000;   // invocations/sec window

interface SubsystemStats {
    samples: number[];
    invocationTimes: number[];
    lastMs: number;
}

const _stats = new Map<string, SubsystemStats>();

// Resolved once at module load. In Vite dev: true. In `vite build`
// (production): false, so `perfMark` becomes a single ternary and a
// passthrough call — no histogram bookkeeping in shipped bundles.
const ENABLED: boolean = (import.meta as { env?: { DEV?: boolean } }).env?.DEV ?? false;

/** @internal */
export function perfMark<T>(name: string, fn: () => T): T {
    if (!ENABLED) return fn();
    const start = performance.now();
    try {
        return fn();
    } finally {
        _record(name, performance.now() - start);
    }
}

/** @internal */
export async function perfMarkAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (!ENABLED) return fn();
    const start = performance.now();
    try {
        return await fn();
    } finally {
        _record(name, performance.now() - start);
    }
}

/**
 * Start a perf mark; returns a stop function. Useful when wrapping a
 * function body in a closure is impractical (multiple return paths,
 * long function). Caller MUST invoke the returned stop function
 * exactly once, ideally in a `finally` block:
 *
 *   const stop = startPerfMark('snap.find');
 *   try {
 *       // ... existing body with multiple returns ...
 *   } finally {
 *       stop();
 *   }
 *
 * In production builds (perf disabled) this returns a shared no-op,
 * so the runtime cost is one indirection — no histogram bookkeeping.
 * @internal
 */
export function startPerfMark(name: string): () => void {
    if (!ENABLED) return _noop;
    const start = performance.now();
    return () => _record(name, performance.now() - start);
}

const _noop = (): void => { /* no-op */ };

function _record(name: string, ms: number) {
    let s = _stats.get(name);
    if (!s) {
        s = { samples: [], invocationTimes: [], lastMs: 0 };
        _stats.set(name, s);
    }
    s.lastMs = ms;
    s.samples.push(ms);
    if (s.samples.length > ROLLING_WINDOW) s.samples.shift();
    const now = performance.now();
    s.invocationTimes.push(now);
    while (s.invocationTimes.length > 0 && now - s.invocationTimes[0] > INVOCATION_WINDOW_MS) {
        s.invocationTimes.shift();
    }
}

/** @internal */
export interface PerfSnapshot {
    name: string;
    lastMs: number;
    p50Ms: number;
    p99Ms: number;
    invocationsPerSec: number;
    sampleCount: number;
}

/** @internal */
export function getPerfSnapshot(): PerfSnapshot[] {
    const out: PerfSnapshot[] = [];
    const now = performance.now();
    for (const [name, s] of _stats) {
        if (s.samples.length === 0) continue;
        // Prune stale invocations on read so the rate stays fresh when
        // a subsystem has gone quiet — without this, the panel would
        // keep reporting yesterday's invocations/sec until the next
        // perfMark on that subsystem.
        while (s.invocationTimes.length > 0 && now - s.invocationTimes[0] > INVOCATION_WINDOW_MS) {
            s.invocationTimes.shift();
        }
        const sorted = s.samples.slice().sort((a, b) => a - b);
        const p50Idx = Math.floor(sorted.length * 0.5);
        const p99Idx = Math.min(Math.floor(sorted.length * 0.99), sorted.length - 1);
        out.push({
            name,
            lastMs: s.lastMs,
            p50Ms: sorted[p50Idx],
            p99Ms: sorted[p99Idx],
            invocationsPerSec: s.invocationTimes.length,
            sampleCount: s.samples.length,
        });
    }
    return out.sort((a, b) => b.p99Ms - a.p99Ms);
}

/** @internal */
export function isPerfEnabled(): boolean {
    return ENABLED;
}

/** @internal */
export function _resetPerfStats(): void {
    _stats.clear();
    _gpuStats.drawCalls = 0;
    _gpuStats.triangles = 0;
    _gpuStats.programs = 0;
}

/**
 * GPU-load telemetry. NOT GPU time — measuring the
 * true nanosecond cost via `EXT_disjoint_timer_query` requires
 * bracketing the actual draw calls, which means taking over the R3F
 * render loop. This app renders through `@react-three/postprocessing`'s
 * effect composer, so a render-loop takeover would bypass the
 * post-processing passes — too invasive for an always-on instrument.
 *
 * Instead we surface `WebGLRenderer.info.render`: draw-call count and
 * triangle count per frame (accumulated across all the effect composer's
 * passes). Read alongside the host's performance panel frame time + per-subsystem CPU
 * marks, this triangulates CPU-vs-GPU-bound:
 *
 *   - high frame time + high draw calls + low CPU-subsystem time
 *     ⇒ GPU / submission bound (the BatchedMesh migration lever)
 *   - high frame time + high CPU-subsystem time
 *     ⇒ CPU bound (the rest of the audit's targets)
 *
 * A true `gpu.frame` timer query remains a documented follow-up; it
 * needs careful integration with the effect composer (wrap the composer's
 * render, not the raw `gl.render`).
 */
interface GpuStats {
    drawCalls: number;
    triangles: number;
    programs: number;
}

const _gpuStats: GpuStats = { drawCalls: 0, triangles: 0, programs: 0 };

/** @internal */
export function setGpuStats(drawCalls: number, triangles: number, programs: number): void {
    if (!ENABLED) return;
    _gpuStats.drawCalls = drawCalls;
    _gpuStats.triangles = triangles;
    _gpuStats.programs = programs;
}

/** @internal */
export function getGpuStats(): Readonly<GpuStats> {
    return _gpuStats;
}
