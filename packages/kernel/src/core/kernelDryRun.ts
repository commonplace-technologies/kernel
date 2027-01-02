/**
 * The options every public verb takes, and its dry run
 * (contract in `docs/kernel/DRY_RUN.md`). `kernelApi.ts` wraps each
 * verb with {@link publicVerb}; the dry run itself is `verbs/DryRun.ts`.
 * @internal
 */
import { say, sentences } from './messages/say';
import {
    dryRunVerb,
    type DryRunResult as DryRunResultImpl,
    type DryRunValue as DryRunValueImpl,
    type VerbOptions as VerbOptionsImpl,
} from './verbs/DryRun';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { Model } from './Model';
import { verbHost } from './commands/ModelHistory';
import { entityIdMark, entityIdOf, entityIdTag } from './half-edge/EntityId';
import { lastStepOf, type Command, type CommandExecutor } from './commands/Command';
import type { KernelVerbName } from './kernelCanRun';
import { operandFault, operandFaultText, subjectFault } from './kernelOperands';
import { VerbOperandError, type MeshVerbContext, type VerbResult, type VerbRunOptions } from './verbs/VerbCore';
import { refusalKind } from './kernelShapes';
import { hasWorkLimits, timeLimitFault } from './WorkLimits';
import { noteServedVerb, runsOnWorker, verbOnWorker, type WorkerVerbOptions } from './verbs/VerbWorker';

/**
 * What a public verb takes after its operands. `{ dryRun: true }` runs
 * the verb's own checks, solve and imprint on a copy of the model and
 * keeps nothing: the model, its history and the entity ids are as they
 * were, and the result is the commit's, its value with the frame of the
 * model the commit would leave ({@link DryRunValue}). `tessellation` says
 * how that frame is drawn.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VerbOptions = VerbOptionsImpl;

/**
 * A dry run's value: the verb's own `value`, and `frame`, the tessellation
 * of the model the commit would leave (the triangles, edge polylines and
 * ids a viewport draws), every face and edge of it, tessellated when
 * first read.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DryRunValue<T> = DryRunValueImpl<T>;

/**
 * What a verb run with `{ dryRun: true }` resolves to: the commit's `ok`,
 * `error`, `notices`, `created` and `removed` (the ids are the ones the
 * commit would draw next), with a {@link DryRunValue}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DryRunResult<T, C extends string = string> = DryRunResultImpl<T, C>;

/**
 * A verb of the kernel: `verb(ctx, params, options)`, committed by
 * default, or dry-run with `{ dryRun: true }`. `P` is the verb's operands
 * (`LoftParams`, `FoldParams`, …), `T` its value (`FoldValue`, …;
 * `undefined` for a verb whose ids in `created` say all it made) and `C`
 * the codes it may refuse with. `Parameters<V>[1]` of a verb `V` is its
 * `P`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Verb<P, T, C extends string, O = unknown> {
    (ctx: MeshVerbContext | Model, params: P, options?: VerbOptionsImpl & O & {
        /** Leave out, or `false`, to commit the change. */
        readonly dryRun?: false;
    }): Promise<VerbResult<T, C>>;
    (ctx: MeshVerbContext | Model, params: P, options: VerbOptionsImpl & O & {
        /** `true` reports what the verb would do and leaves the model as it was. */
        readonly dryRun: true;
    }): Promise<DryRunResultImpl<T, C>>;
    (ctx: MeshVerbContext | Model, params: P, options?: VerbOptionsImpl & O): Promise<VerbResult<T, C> | DryRunResultImpl<T, C>>;
}

/**
 * How-words a verb takes in its options (the third argument), and where
 * the verb reads them among its own operands: at the top (`under` left
 * out) or in one nested object. A caller gives them in the options only;
 * given in the operands, the verb refuses (since 0.2.0).
 * @internal
 */
export interface Adjuncts {
    /** The words, as the options name them. */
    readonly keys: readonly string[];
    /** The operand object the verb reads them from, when not the operands themselves. */
    readonly under?: string;
}

/** Each public verb's how-words, as `publicVerb` declares them. */
const ADJUNCTS = new Map<KernelVerbName, readonly Adjuncts[]>();

/**
 * Why `params` cannot be verb `name`'s operands because they carry a
 * how-word the options give, or `undefined`. `canRun` asks this so it
 * refuses what the verb refuses.
 * @internal
 */
export function misplacedAdjunctFault(name: KernelVerbName, params: unknown, adjuncts: readonly Adjuncts[] = ADJUNCTS.get(name) ?? []): string | undefined {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) return undefined;
    const out = params as Record<string, unknown>;
    for (const { keys, under } of adjuncts) {
        const given = under === undefined ? out : out[under];
        const misplaced = given !== null && typeof given === 'object' ? keys.find((k) => (given as Record<string, unknown>)[k] !== undefined) : undefined;
        if (misplaced) return sentences(say('in-operands/invalid-operands', { verb: name, word: misplaced }));
    }
    return undefined;
}

/** `params` with the how-words of `options` put where the verb reads them, or why they cannot be. */
function placeAdjuncts(name: KernelVerbName, params: unknown, options: object | undefined, adjuncts: readonly Adjuncts[]): { params: unknown } | { fault: string } {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) return { params };
    let out = params as Record<string, unknown>;
    const fault = misplacedAdjunctFault(name, params, adjuncts);
    if (fault) return { fault };
    if (!options) return { params };
    for (const { keys, under } of adjuncts) {
        const moved = Object.fromEntries(keys.flatMap((k) => {
            const v = (options as Record<string, unknown>)[k];
            return v === undefined ? [] : [[k, v]];
        }));
        if (Object.keys(moved).length === 0) continue;
        const held = under === undefined ? out : out[under];
        const into = held !== null && typeof held === 'object' && !Array.isArray(held) ? (held as Record<string, unknown>) : {};
        out = under === undefined ? { ...out, ...moved } : { ...out, [under]: { ...into, ...moved } };
    }
    return { params: out };
}

/**
 * Give a verb the public verb's options (`kernelApi.ts`), behind the one
 * operand parse (`kernelOperands.ts`): operands that are not verb
 * `name`'s refuse with `invalid-operands` before the verb runs.
 * @internal
 */
export function publicVerb<P, T, C extends string, O = unknown>(
    name: KernelVerbName,
    verb: (ctx: MeshVerbContext, params: P, run?: VerbRunOptions) => Promise<VerbResult<T, C>>,
    adjuncts: readonly Adjuncts[] = [],
): Verb<P, T, C, O> {
    if (adjuncts.length > 0) ADJUNCTS.set(name, adjuncts);
    const served = ((subject: MeshVerbContext | Model, given: P, options?: VerbOptionsImpl) => {
        const stranger = subjectFault(name, subject);
        if (stranger) return Promise.resolve(refusedAtBoundary<T, C>('invalid-operands', operandFaultText(stranger)));
        const ctx = verbHost(subject, options?.cameraId);
        const placed = placeAdjuncts(name, given, options, adjuncts);
        if ('fault' in placed) return Promise.resolve(refusedAtBoundary<T, C>('invalid-operands', placed.fault));
        const params = placed.params as P;
        const bad = operandFault(name, params);
        if (bad) return Promise.resolve(refusedAtBoundary<T, C>('invalid-operands', operandFaultText(bad, { formatDistance: ctx.formatDistance })));
        const limitFault = timeLimitFault(options?.timeLimit);
        if (limitFault) return Promise.resolve(refusedAtBoundary<T, C>('invalid-operands', sentences(say('time-limit/invalid-operands', { verb: name }))));
        try {
            // On a worker the verb runs these same checks again, on its copy.
            if (runsOnWorker(subject, options)) {
                const before = topStep(ctx.commandManager);
                const mark = entityIdMark();
                return verbOnWorker<T, C>(name, subject as Model, given, options as WorkerVerbOptions).then((result) => {
                    if (result.ok && !options?.dryRun) noteEdit(ctx.commandManager, before, name, params, mark);
                    return result;
                });
            }
            if (options?.dryRun) return dryRunVerb(ctx, options, (host, run) => verb(host, params, run));
            const before = topStep(ctx.commandManager);
            const mark = entityIdMark();
            const limits = { signal: options?.signal, timeLimit: options?.timeLimit };
            return verb(ctx, params, hasWorkLimits(limits) ? { limits } : undefined).then((result) => {
                if (result.ok) noteEdit(ctx.commandManager, before, name, params, mark);
                return result;
            });
        } catch (e) {
            // A verb that is not `async` can throw before its promise
            // exists; the contract is a result, never a throw.
            const code = e instanceof VerbOperandError ? e.code : 'threw';
            return Promise.resolve(refusedAtBoundary<T, C>(code, e instanceof Error ? e.message : String(e)));
        }
    }) as Verb<P, T, C, O>;
    noteServedVerb(name, served as never);
    return served;
}

function topStep(executor: CommandExecutor): Command | null {
    return typeof executor.lastStep === 'function' ? lastStepOf(executor) : null;
}

/**
 * The operands as a save writes them: a copy in plain JSON, or
 * `undefined` when they hold anything else (a model, a function, a typed
 * array, a number JSON cannot write). Walks the operands once, without
 * reading into an object that is not plain.
 */
function savedParams(params: unknown, depth = 0): unknown {
    if (depth > 64) return undefined;
    if (params === null || typeof params === 'string' || typeof params === 'boolean') return params;
    if (typeof params === 'number') return Number.isFinite(params) ? params : undefined;
    if (Array.isArray(params)) {
        const out: unknown[] = [];
        for (const x of params) {
            const y = savedParams(x, depth + 1);
            if (y === undefined) return undefined;
            out.push(y);
        }
        return out;
    }
    if (typeof params !== 'object' || Object.getPrototypeOf(params) !== Object.prototype) return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
        if (v === undefined) continue;
        const y = savedParams(v, depth + 1);
        if (y === undefined) return undefined;
        out[k] = y;
    }
    return out;
}

/** Record the edit a public verb just committed (`since.edits`); one whose operands cannot be written down is not recorded, so the record says it is not whole. */
function noteEdit(executor: CommandExecutor, before: Command | null, verb: string, params: unknown, mark: number): void {
    if (!executor.noteEdit) return;
    const step = topStep(executor);
    if (!step || step === before) return;
    const saved = savedParams(params);
    if (saved === undefined) return;
    const drew = entityIdMark() > mark;
    executor.noteEdit(step, drew ? { verb, params: saved, firstId: entityIdOf(entityIdTag(), mark) } : { verb, params: saved });
}

function refusedAtBoundary<T, C extends string>(code: string, message: string): VerbResult<T, C> {
    return {
        ok: false,
        error: { code: code as C, message, kind: refusalKind(code) },
        notices: [],
        created: { vertices: [], halfEdges: [], faces: [] },
        removed: { vertices: [], halfEdges: [], faces: [] },
        became: { faces: [], halfEdges: [], vertices: [], bodies: [] },
    };
}

/**
 * `T` with every `readonly` taken off, all the way down: the shape a
 * verb's own schema-typed operands have, for a public operand type that
 * is read-only.
 * @internal
 */
export type Mutable<T> = T extends (...args: never[]) => unknown
    ? T
    : T extends HalfEdgeMesh ? T
    : T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;

/**
 * {@link publicVerb} for a verb whose operands and value have public names
 * (`verbTypes.ts`): `verb` must take the read-only `P` with `readonly`
 * taken off and resolve to a value assignable to `T`, so the names cannot
 * drift from the verb. The verb reads its operands and never writes them.
 * @internal
 */
export function namedVerb<P, T, C extends string, O = unknown>(
    name: KernelVerbName,
    verb: (ctx: MeshVerbContext, params: Mutable<P>, run?: VerbRunOptions) => Promise<VerbResult<T, C>>,
    adjuncts: readonly Adjuncts[] = [],
): Verb<P, T, C, O> {
    return publicVerb<P, T, C, O>(name, verb as (ctx: MeshVerbContext, params: P, run?: VerbRunOptions) => Promise<VerbResult<T, C>>, adjuncts);
}
