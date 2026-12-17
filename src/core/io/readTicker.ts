/**
 * Progress and cancel for a long read: where it stands, what stops it,
 * and the clock that checks one and reports the other. Every file reader
 * uses these, the add-on packages through the kernel.
 * @internal
 */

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
 * What a ticker reads of a reader's control: its signal and its progress callback.
 * @internal
 */
export interface TickerControl {
    /** Stops the read between steps. */
    readonly signal?: ReadSignal;
    /** Called at most about every 100 ms, and always when a stage closes. */
    readonly onProgress?: (progress: ReadProgress) => void;
}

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
    private readonly control: TickerControl;
    constructor(control: TickerControl = {}) { this.control = control; }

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
