/**
 * The options every public verb takes, and its dry run
 * (contract in `docs/kernel/DRY_RUN.md`). `kernelApi.ts` wraps each
 * verb with {@link publicVerb}; the dry run itself is `verbs/DryRun.ts`.
 * @internal
 */
import {
    dryRunVerb,
    type DryRunResult as DryRunResultImpl,
    type DryRunValue as DryRunValueImpl,
    type VerbOptions as VerbOptionsImpl,
} from './verbs/DryRun';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { KernelVerbName } from './kernelCanRun';
import { operandFault } from './kernelOperands';
import { VerbOperandError, type MeshVerbContext, type VerbResult, type VerbRunOptions } from './verbs/VerbCore';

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
export interface Verb<P, T, C extends string> {
    (ctx: MeshVerbContext, params: P, options?: VerbOptionsImpl & {
        /** Leave out, or `false`, to commit the change. */
        readonly dryRun?: false;
    }): Promise<VerbResult<T, C>>;
    (ctx: MeshVerbContext, params: P, options: VerbOptionsImpl & {
        /** `true` reports what the verb would do and leaves the model as it was. */
        readonly dryRun: true;
    }): Promise<DryRunResultImpl<T, C>>;
    (ctx: MeshVerbContext, params: P, options?: VerbOptionsImpl): Promise<VerbResult<T, C> | DryRunResultImpl<T, C>>;
}

/**
 * Give a verb the public verb's options (`kernelApi.ts`), behind the one
 * operand parse (`kernelOperands.ts`): operands that are not verb
 * `name`'s refuse with `invalid-operands` before the verb runs.
 * @internal
 */
export function publicVerb<P, T, C extends string>(
    name: KernelVerbName,
    verb: (ctx: MeshVerbContext, params: P, run?: VerbRunOptions) => Promise<VerbResult<T, C>>,
): Verb<P, T, C> {
    return ((ctx: MeshVerbContext, params: P, options?: VerbOptionsImpl) => {
        const bad = operandFault(name, params);
        if (bad) return Promise.resolve(refusedAtBoundary<T, C>('invalid-operands', bad));
        try {
            return options?.dryRun
                ? dryRunVerb(ctx, options, (host, run) => verb(host, params, run))
                : verb(ctx, params);
        } catch (e) {
            // A verb that is not `async` can throw before its promise
            // exists; the contract is a result, never a throw.
            const code = e instanceof VerbOperandError ? e.code : 'threw';
            return Promise.resolve(refusedAtBoundary<T, C>(code, e instanceof Error ? e.message : String(e)));
        }
    }) as Verb<P, T, C>;
}

function refusedAtBoundary<T, C extends string>(code: string, message: string): VerbResult<T, C> {
    return {
        ok: false,
        error: { code: code as C, message },
        notices: [],
        created: { vertices: [], halfEdges: [], faces: [] },
        removed: { vertices: [], halfEdges: [], faces: [] },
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
export function namedVerb<P, T, C extends string>(
    name: KernelVerbName,
    verb: (ctx: MeshVerbContext, params: Mutable<P>, run?: VerbRunOptions) => Promise<VerbResult<T, C>>,
): Verb<P, T, C> {
    return publicVerb(name, verb as (ctx: MeshVerbContext, params: P, run?: VerbRunOptions) => Promise<VerbResult<T, C>>);
}
