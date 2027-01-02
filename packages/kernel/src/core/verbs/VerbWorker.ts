/**
 * A verb run on a worker (the verb options' `workers`): the page that
 * asks stays live while the verb works, and a cancel ends the worker at
 * once, mid-step, which on the page's own thread it cannot (`WorkLimits.ts`).
 *
 * The page sends the model whole (its JSON, as the readers send a mesh),
 * the operands, the tolerances the model works under and where the id
 * counter stands. The worker ({@link serveVerbsOn}) rebuilds the model,
 * runs the same public verb on it, and sends back the result and, when
 * the verb committed, the model as it then stands. The page keeps that as
 * one step of the model's own history, named as the verb named it, with
 * what became of its ids. The worker draws ids with the page's tag from
 * where the page's counter stood, and the page's load of the copy moves
 * its counter past them (`reserveEntityIds`), so ids are as a run on the
 * page would draw them.
 *
 * A model changed on the page while its verb ran on a worker is left as
 * it is, and the verb refuses `model-changed`: keeping the worker's copy
 * would take back that change.
 * @internal
 */
import { SnapshotCommand } from '../commands/MeshCommands';
import { historyOf } from '../commands/ModelHistory';
import type { Command } from '../commands/Command';
import { drawEntityIdsAs, entityIdMark, entityIdTag } from '../half-edge/EntityId';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { isModel, meshOf } from '../half-edge/ModelTable';
import { loadKernel } from '../kernelLoad';
import { refusalKind } from '../kernelShapes';
import { sentences, say } from '../messages/say';
import type { Model } from '../Model';
import { giveTolerances, hasOwnTolerances, tolerancesFor, withModelTolerances } from '../ModelTolerances';
import { decoder, encoder, functionIn, type ReadWorkerScope, type ReadWorkers } from '../io/generated-import/readWorker';
import type { ReadSignal } from '../io/generated-import/readControl';
import type { VerbResult } from './VerbCore';

/** A public verb as a worker calls it: the subject model, the operands and the options. */
type ServedVerb = (model: Model, params: unknown, options?: Record<string, unknown>) => Promise<VerbResult<unknown, string>>;

const VERBS = new Map<string, ServedVerb>();

/**
 * Note a public verb by its name, for a worker to run (`publicVerb`
 * notes each one it makes).
 * @internal
 */
export function noteServedVerb(name: string, verb: ServedVerb): void {
    VERBS.set(name, verb);
}

type Tolerances = ReturnType<typeof tolerancesFor>;

/** The models among `v`'s parts (an operand's `other`), in the order a walk meets them, the same on both sides. */
function modelsIn(v: unknown, out: Model[] = []): Model[] {
    if (isModel(v)) { out.push(v); return out; }
    if (Array.isArray(v)) { for (const x of v) modelsIn(x, out); return out; }
    if (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) for (const x of Object.values(v)) modelsIn(x, out);
    return out;
}

interface VerbAsk {
    readonly kind: 'verb';
    readonly verb: string;
    readonly model: unknown;
    readonly params: unknown;
    readonly options: Record<string, unknown>;
    readonly tolerances: Tolerances;
    /** The tolerances of each other model the operands and options name, in {@link modelsIn}'s order: `null` for one with none of its own. */
    readonly others: readonly (Tolerances | null)[];
    readonly ids: { readonly tag: string; readonly count: number };
}

type VerbAnswer =
    | { readonly type: 'done'; readonly result: unknown; readonly model?: unknown; readonly step?: string }
    | { readonly type: 'error'; readonly name: string; readonly message: string };

/**
 * Serve verbs on a worker's scope: load the kernel, then run each verb
 * the page sends on the model it sends with it, and send back the result
 * and the model as the verb left it.
 * @internal
 */
export function serveVerbsOn(scope: ReadWorkerScope): void {
    const loaded = loadKernel();
    scope.onmessage = (event) => {
        const ask = event.data as VerbAsk;
        if (ask?.kind !== 'verb') return;
        void (async () => {
            try {
                await loaded;
                const verb = VERBS.get(ask.verb);
                if (!verb) throw new Error(`verb worker: no verb "${ask.verb}"`);
                const decode = decoder([]);
                const model = decode(ask.model) as Model;
                const params = decode(ask.params);
                const options = decode(ask.options) as Record<string, unknown>;
                const mesh = meshOf(model);
                giveTolerances(mesh, ask.tolerances);
                // The other models keep their own tolerances, as on the page (a Boolean warns when one is coarser).
                modelsIn([params, options]).forEach((m, k) => { const t = ask.others[k]; if (t) giveTolerances(meshOf(m), t); });
                const history = historyOf(mesh);
                const before = history.lastStep();
                const restore = drawEntityIdsAs(ask.ids.tag, ask.ids.count);
                let result: VerbResult<unknown, string>;
                try {
                    result = await verb(model, params, options);
                } finally {
                    restore();
                }
                const step = history.lastStep();
                const committed = result.ok && !options.dryRun && step !== before;
                const encode = encoder([]);
                scope.postMessage({
                    type: 'done',
                    result: encode(result),
                    ...(committed ? { model: withModelTolerances(mesh, () => meshToJSON(mesh)), step: (step as { name?: string } | null)?.name } : {}),
                } satisfies VerbAnswer);
            } catch (e) {
                scope.postMessage({ type: 'error', name: e instanceof Error ? e.name : 'Error', message: e instanceof Error ? e.message : String(e) } satisfies VerbAnswer);
            }
        })();
    };
}

/**
 * The options a verb on a worker reads: what crosses, and what the page keeps.
 * @internal
 */
export interface WorkerVerbOptions {
    readonly signal?: ReadSignal;
    readonly timeLimit?: number;
    readonly workers: ReadWorkers;
    readonly [key: string]: unknown;
}

/** `unite` → `Unite`, `markCrease` → `Mark Crease`, `draw.cuboid` → `Draw Cuboid`: a step's name in Title Case, before the verb names it. */
function titleOf(verb: string): string {
    return verb.split(/[.]|(?=[A-Z])/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function refused<T, C extends string>(code: string, message: string): VerbResult<T, C> {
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
 * Run the public verb `name` on a worker `options.workers` makes, on
 * `model` with `params`. Refuses `canceled` when `options.signal` aborts
 * (the worker ends at once), `timed-out` when `options.timeLimit` passes
 * first, `invalid-operands` when an operand is a function, `model-changed`
 * when the model changed on the page meanwhile, and `threw` when the
 * worker fails. The model changes only when the verb committed, as one
 * step of its history.
 * @internal
 */
export function verbOnWorker<T, C extends string>(name: string, model: Model, params: unknown, options: WorkerVerbOptions): Promise<VerbResult<T, C>> {
    const { signal, timeLimit, workers: _, ...rest } = options;
    const title = titleOf(name);
    if (signal?.aborted) return Promise.resolve(refused<T, C>('canceled', sentences(say('canceled', { verb: title }))));
    const fn = functionIn(params, 'operands') ?? functionIn(rest, 'options');
    if (fn) return Promise.resolve(refused<T, C>('invalid-operands', sentences(say('workers/invalid-operands', { verb: name, operand: fn }))));
    const mesh = meshOf(model);
    const history = historyOf(mesh);
    const before = history.lastStep();
    const encode = encoder([]);
    const ask: VerbAsk = {
        kind: 'verb',
        verb: name,
        model: encode(model),
        params: encode(params),
        options: encode(rest) as Record<string, unknown>,
        tolerances: tolerancesFor(mesh),
        others: modelsIn([params, rest]).map((m) => (hasOwnTolerances(meshOf(m)) ? tolerancesFor(meshOf(m)) : null)),
        ids: { tag: entityIdTag(), count: entityIdMark() },
    };
    const worker = options.workers.create();
    return new Promise<VerbResult<T, C>>((resolve) => {
        let ended = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const end = (result: VerbResult<T, C>) => {
            if (ended) return;
            ended = true;
            if (timer !== undefined) clearTimeout(timer);
            signal?.removeEventListener?.('abort', onAbort);
            worker.onmessage = null;
            if (worker.onerror !== undefined) worker.onerror = null;
            void worker.terminate();
            resolve(result);
        };
        const onAbort = () => end(refused('canceled', sentences(say('canceled', { verb: title }))));
        signal?.addEventListener?.('abort', onAbort);
        if (timeLimit !== undefined) {
            timer = setTimeout(() => end(refused('timed-out', sentences(say('timed-out', { verb: title, seconds: timeLimit / 1000 })))), timeLimit);
        }
        const threw = () => end(refused('threw', sentences(say('threw'))));
        worker.onerror = threw;
        worker.onmessage = (event) => {
            if (ended) return;
            const answer = event.data as VerbAnswer;
            if (answer.type !== 'done') { threw(); return; }
            const result = decoder([])(answer.result) as VerbResult<T, C>;
            if (!result.ok || answer.model === undefined) { end(result); return; }
            if (history.lastStep() !== before) { end(refused('model-changed', sentences(say('model-changed', { verb: title })))); return; }
            try {
                const json = answer.model;
                const committed = withModelTolerances(mesh, () => history.execute(new SnapshotCommand(mesh, () => meshFromJSON(mesh, json), answer.step ?? title)));
                const step: Command | null = history.lastStep();
                if (!committed || step === before) { threw(); return; }
                if (step) history.noteBecame(step, result.became);
                end(result);
            } catch {
                threw();
            }
        };
        worker.postMessage(ask);
    });
}

/**
 * Whether a verb call runs on a worker: `workers` given, the subject a model.
 * @internal
 */
export function runsOnWorker(subject: unknown, options: { readonly workers?: ReadWorkers } | undefined): boolean {
    return options?.workers !== undefined && isModel(subject);
}
