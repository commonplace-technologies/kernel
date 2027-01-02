/**
 * Progress, cancel and bodies-as-built for the file readers: what an
 * app hands a reader to watch a long read, stop it, and show each body as
 * soon as it is final.
 * @internal
 */
import { buildDefinition, type BuildDefinitionsOptions, type BuiltDefinition } from './buildFromImportIR';
import { METERS_PER_UNIT, type ImportDefinition, type ImportIR } from './ImportIR';
import { boxDiagonal, keptUnlessHollow } from './importShellMeasure';
import { hypot3 } from '../../math/hypot';
import type { ReadWorkers } from './readWorker';
import { maxOf } from '../../lists';

/**
 * Where a read stands: `stage` names the step (`'parse'`; `'fit'`, an
 * STL read fitting surfaces; `'build'`; `'check'`), and `done` of `total`
 * counts its units (definitions for `'build'`). `done === total` closes a
 * stage.
 * @internal
 */
export interface ReadProgress {
    /** The step the read is on. */
    readonly stage: 'parse' | 'fit' | 'build' | 'sweep' | 'cut' | 'check';
    /** Units of the step done so far. */
    readonly done: number;
    /** Units of the step in all. `done === total` closes the step. */
    readonly total: number;
}

/**
 * What a read is stopped by: an `AbortSignal` (an `AbortController`'s
 * `signal`) is one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ReadSignal {
    /** Whether the read has been asked to stop. */
    readonly aborted: boolean;
    /** Why the read was asked to stop. */
    readonly reason?: unknown;
    /** Listen for the request to stop. */
    addEventListener?(type: 'abort', listener: () => void): void;
    /** Stop listening for the request to stop. */
    removeEventListener?(type: 'abort', listener: () => void): void;
}

/**
 * What every reader takes to watch and stop a read.
 * @internal
 */
export interface ReadControl {
    /** Stops the read between steps: the reader's promise rejects with the signal's reason (an `AbortError` by default). */
    readonly signal?: ReadSignal;
    /** Called at most about every 100 ms, and always when a stage closes. */
    readonly onProgress?: (progress: ReadProgress) => void;
    /** Run the read on a worker these make (see `readOnWorker`); none runs it where it is called. */
    readonly workers?: ReadWorkers;
}

/** Progress at most this often, in milliseconds. */
const PROGRESS_MS = 100;
/** A read gives the page back after this long, in milliseconds. */
const YIELD_MS = 16;

/** What an abort throws when its signal names no reason. */
function abortError(): Error {
    const e = new Error('The read was stopped.');
    e.name = 'AbortError';
    return e;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * One read's clock: {@link ReadTicker.step} checks the signal, reports
 * progress no more often than {@link PROGRESS_MS}, and gives the event
 * loop a turn once {@link YIELD_MS} has passed since the last one, so a
 * page stays responsive and a cancel lands.
 * @internal
 */
export class ReadTicker {
    private lastProgress = -Infinity;
    private lastYield = now();
    private readonly control: ReadControl;
    constructor(control: ReadControl = {}) { this.control = control; }

    /** Throws the signal's reason when the read was stopped. */
    check(): void {
        const signal = this.control.signal;
        if (signal?.aborted) throw signal.reason ?? abortError();
    }

    /** Reports `done` of `total` for `stage` (always when they are equal). */
    progress(stage: ReadProgress['stage'], done: number, total: number): void {
        const on = this.control.onProgress;
        if (!on) return;
        const t = now();
        if (done < total && t - this.lastProgress < PROGRESS_MS) return;
        this.lastProgress = t;
        on({ stage, done, total });
    }

    /** {@link progress}, a turn for the event loop when one is due, then {@link check}. */
    async step(stage: ReadProgress['stage'], done: number, total: number): Promise<void> {
        this.check();
        this.progress(stage, done, total);
        if (now() - this.lastYield >= YIELD_MS) {
            await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
            this.lastYield = now();
        }
        this.check();
    }
}

/**
 * The definitions of `ir` built one at a time, as `buildDefinitions`
 * builds them, giving the event loop a turn between them and stopping
 * there when the read is canceled. A body is handed to `emit` as soon as
 * it is final: at once when it is thick enough against an upper bound on
 * the largest part ({@link importSizeBound}), else after the last
 * definition, when the largest part is known. The result is the same as
 * `buildDefinitions`'s.
 * @internal
 */
export async function buildDefinitionsStreamed(
    ir: ImportIR, opts: BuildDefinitionsOptions, ticker: ReadTicker, emit: (b: BuiltDefinition) => void, share?: BuildShare,
): Promise<BuiltDefinition[]> {
    const scale = METERS_PER_UNIT[ir.units.unit];
    const bound = importSizeBound(ir.definitions, scale);
    const definitions = share ? ir.definitions.filter(share.builds) : ir.definitions;
    const total = definitions.length;
    const built: BuiltDefinition[] = [];
    const sent = new Set<BuiltDefinition>();
    for (let i = 0; i < total; i++) {
        await ticker.step('build', i, total);
        const b = buildDefinition(definitions[i], opts, scale);
        built.push(b);
        if (b.status === 'built' && b.mesh && keptUnlessHollow(b, bound) === b) { sent.add(b); emit(b); }
    }
    ticker.progress('build', total, total);
    const largest = Math.max(0, maxOf(built.map((b) => (b.mesh && b.mesh.vertices.size ? boxDiagonal(b.mesh) : 0))));
    const size = share ? await share.largest(largest) : largest;
    const final = built.map((b) => (sent.has(b) ? b : keptUnlessHollow(b, size)));
    for (const b of final) if (!sent.has(b) && b.status === 'built' && b.mesh) emit(b);
    return final;
}

/**
 * One worker's share of a build spread over several: the definitions it
 * builds, and the largest part over every share (`largest` is given this
 * share's and answers once every share has given its own), which the
 * thin-part check measures against.
 * @internal
 */
export interface BuildShare {
    builds: (definition: ImportDefinition) => boolean;
    largest: (mine: number) => Promise<number>;
}

/**
 * No smaller than the diagonal, in meters, of any part `definitions`
 * build: the box over every point they state (corners, control points,
 * centers; a unit direction only widens it), widened by four times the
 * largest radius they state (a sphere cap or torus bulges past its
 * edges by less), with slack for the weld.
 * @internal
 */
export function importSizeBound(definitions: readonly ImportDefinition[], scale: number): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let radius = 0;
    const walk = (v: unknown, key: string): void => {
        if (typeof v === 'number') {
            if (/radius|ring|minor/i.test(key) && Number.isFinite(v)) radius = Math.max(radius, Math.abs(v));
            return;
        }
        if (typeof v !== 'object' || v === null) return;
        if (Array.isArray(v)) {
            if (v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
                for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], v[a] as number); hi[a] = Math.max(hi[a], v[a] as number); }
                return;
            }
            for (const x of v) walk(x, key);
            return;
        }
        for (const [k, x] of Object.entries(v)) walk(x, k);
    };
    walk(definitions, '');
    const diag = lo[0] <= hi[0] ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    return 1.01 * scale * (diag + 4 * radius);
}
