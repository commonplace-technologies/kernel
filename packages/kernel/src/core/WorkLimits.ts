/**
 * How a caller stops a verb: a signal and a time limit, read at
 * checkpoints inside the verb's work.
 *
 * A verb's work runs synchronously on the caller's thread (the runner
 * loads what it needs first, then runs the step without giving the event
 * loop a turn). Nothing else runs on that thread meanwhile, so:
 *
 * - a signal fired before the step starts (while the verb's chunks load,
 *   or before the call) stops it there; a signal fired by code on the same
 *   thread cannot fire during the step, since that code is not running.
 *   (An `AbortSignal`'s flag flips only when this thread runs the abort,
 *   so a click, a timer or a worker's message cannot reach the step
 *   either.) A signal whose `aborted` reads memory another thread writes
 *   (a `SharedArrayBuffer`) does land at the next checkpoint.
 * - a time limit is read off the clock at the checkpoints, so it lands
 *   during the step, at the first checkpoint past the limit.
 *
 * A stop throws {@link WorkStopped} out of the checkpoint. The history
 * puts back a step that throws, so the model is as it was; the runner
 * turns the throw into the verb's `canceled` or `timed-out` refusal. A
 * stop is sticky: once tripped, every later checkpoint in the same verb
 * throws again, so code that catches a failure and tries another way
 * stops at its first checkpoint too.
 * @internal
 */
import type { ReadSignal } from './io/generated-import/readControl';

/**
 * What stops a verb: a signal, a time limit in milliseconds, or both.
 * @internal
 */
export interface WorkLimits {
    /** Stops the verb at its next checkpoint once aborted. */
    readonly signal?: ReadSignal;
    /** Milliseconds from the start of the verb's step after which it stops. */
    readonly timeLimit?: number;
}

/**
 * Why a verb stopped.
 * @internal
 */
export type WorkStopReason = 'canceled' | 'timed-out';

/**
 * What a checkpoint throws when the verb was asked to stop. Not a
 * kernel failure: the runner reports it as the verb's refusal.
 * @internal
 */
export class WorkStopped extends Error {
    readonly reason: WorkStopReason;
    /** The time limit the verb had, for `timed-out`. */
    readonly timeLimit: number | undefined;
    /** Milliseconds from the start of the step to the stop. */
    readonly elapsed: number;
    constructor(reason: WorkStopReason, elapsed: number, timeLimit?: number) {
        super(reason === 'canceled' ? 'The work was canceled.' : `The work ran past its time limit of ${timeLimit} ms.`);
        this.name = 'WorkStopped';
        this.reason = reason;
        this.timeLimit = timeLimit;
        this.elapsed = elapsed;
    }
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Checkpoints between two reads of the clock: a read costs far more than the count. */
const CLOCK_EVERY = 64;

interface Scope {
    readonly signal: ReadSignal | undefined;
    readonly started: number;
    readonly deadline: number;
    readonly timeLimit: number | undefined;
    count: number;
    stopped: WorkStopped | null;
}

let scope: Scope | null = null;

/**
 * Whether `limits` asks for anything: a signal, or a time limit.
 * @internal
 */
export function hasWorkLimits(limits: WorkLimits | undefined): limits is WorkLimits {
    return !!limits && (limits.signal !== undefined || limits.timeLimit !== undefined);
}

/**
 * Why `timeLimit` cannot be a time limit, or `undefined` when it can (or
 * is left out): a number of milliseconds above zero.
 * @internal
 */
export function timeLimitFault(timeLimit: unknown): string | undefined {
    if (timeLimit === undefined) return undefined;
    if (typeof timeLimit !== 'number' || !Number.isFinite(timeLimit) || timeLimit <= 0) return 'a number of milliseconds above zero';
    return undefined;
}

/**
 * Run `fn` with `limits` in force for its checkpoints; the limits in
 * force before come back after. `undefined` runs it with none, as
 * {@link withoutWorkLimits} does. The clock starts here.
 * @internal
 */
export function withWorkLimits<T>(limits: WorkLimits | undefined, fn: () => T): T {
    const outer = scope;
    const started = now();
    scope = hasWorkLimits(limits)
        ? {
            signal: limits.signal,
            started,
            deadline: limits.timeLimit === undefined ? Infinity : started + limits.timeLimit,
            timeLimit: limits.timeLimit,
            count: 0,
            stopped: null,
        }
        : null;
    try {
        return fn();
    } finally {
        scope = outer;
    }
}

/**
 * Run `fn` with no limits in force: work that must not stop part-way
 * once begun.
 * @internal
 */
export function withoutWorkLimits<T>(fn: () => T): T {
    return withWorkLimits(undefined, fn);
}

function trip(s: Scope, reason: WorkStopReason, t: number): never {
    s.stopped ??= new WorkStopped(reason, t - s.started, s.timeLimit);
    throw s.stopped;
}

/**
 * A checkpoint: throws {@link WorkStopped} when the verb running has been
 * canceled or is past its time limit. Cheap enough for an inner loop: with
 * no limits in force it reads one variable, and it reads the clock once
 * every {@link CLOCK_EVERY} calls.
 * @internal
 */
export function checkWork(): void {
    const s = scope;
    if (s === null) return;
    if (s.stopped) throw s.stopped;
    if (s.signal?.aborted) trip(s, 'canceled', now());
    if (++s.count % CLOCK_EVERY !== 0) return;
    const t = now();
    if (t > s.deadline) trip(s, 'timed-out', t);
}

/**
 * A checkpoint that reads the clock whatever the count: for the end of a
 * step, so a step that ran past its limit between checkpoints does not
 * commit.
 * @internal
 */
export function checkWorkNow(): void {
    const s = scope;
    if (s === null) return;
    if (s.stopped) throw s.stopped;
    const t = now();
    if (s.signal?.aborted) trip(s, 'canceled', t);
    if (t > s.deadline) trip(s, 'timed-out', t);
}

/**
 * The stop the verb running has tripped, or `null`: a stop that code
 * inside the verb caught and answered with some other failure is still
 * the reason the verb did not finish.
 * @internal
 */
export function workStopped(): WorkStopped | null {
    return scope?.stopped ?? null;
}

/**
 * Throws `error` again when it is a stop: for a `catch` that turns any
 * failure into a refusal or a second try, so a stop ends the verb there
 * rather than starting more work.
 * @internal
 */
export function rethrowStop(error: unknown): void {
    if (error instanceof WorkStopped) throw error;
}
