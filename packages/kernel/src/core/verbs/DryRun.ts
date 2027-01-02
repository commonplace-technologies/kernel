/**
 * A verb's dry run: the verb itself, run on a copy
 * of the edited mesh with a history of its own, so the answer is the
 * commit's (same checks, same solve, same imprint, same refusal) and the
 * model, its history and the entity ids are as they were.
 *
 * The copy's postcondition refusals and sheds are not reported on the
 * gate's global channels (the dry run's result is the report), and the
 * host's edit guard, where it has one, refuses a read-only Context here
 * as it does on commit.
 *
 * Each dry run has its own copy (`HalfEdgeMesh.clone`), so dry runs of one
 * mesh at once do not meet, and its frame is a whole frame (every face and
 * edge emitted). The cost is the copy, the commit's own solve and undo
 * snapshot, and, when `frame` is first read, the tessellation of the copy.
 *
 * Ids: between the runner's `enter` and `exit` hooks (`VerbRunOptions.sandbox`)
 * the verb runs synchronously, and the id counter is put back at `exit`.
 * The ids in a dry run's value and frame are therefore the ids the same
 * commit would draw next. An id a verb draws outside that window (before
 * its runner starts) is spent, never reused.
 * @internal
 */
import { MeshHistory, type MeshHistoryEditGuard } from '../commands/MeshHistory';
import { quietMeshPostconditionChannels } from '../commands/MeshPostconditionGate';
import { entityIdMark, rewindEntityIds } from '../half-edge/EntityId';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelTessellation, type TessellationFrame, type TessellationOptions } from '../half-edge/KernelTessellation';
import { activeCameraOf, definitionToEdit, type MeshVerbContext, type VerbResult, type VerbRunOptions } from './VerbCore';
import { refusalKind } from '../kernelShapes';
import type { ReadSignal } from '../io/generated-import/readControl';
import type { Workers } from '../workerApi';

/**
 * The options a public verb takes besides its operands.
 * @internal
 */
export interface VerbOptions {
    /**
     * Run the verb on a copy of the model and keep nothing: the result is
     * the commit's, with the frame of the model it would leave.
     */
    readonly dryRun?: boolean;
    /** How the dry run's frame is drawn (default: no heatmap, no debug colors). */
    readonly tessellation?: Partial<TessellationOptions>;
    /**
     * The saved camera the change is drawn from, which a drawn entity's
     * lineage records. Read when the verb's subject is a `Model`; an edit
     * context answers its own active camera.
     */
    readonly cameraId?: string;
    /**
     * Stops the verb: aborted before the verb's work starts, the verb
     * refuses `canceled` and changes nothing. An `AbortController`'s
     * `signal` is one. The work runs on the caller's thread without a
     * pause, so a signal aborted by code on that thread (a click, a timer)
     * cannot land once the work has begun: use `timeLimit` for that, or
     * `workers`.
     */
    readonly signal?: ReadSignal;
    /**
     * The most milliseconds the verb's work may take. A verb not finished
     * by then stops at its next checkpoint, refuses `timed-out` and
     * changes nothing.
     */
    readonly timeLimit?: number;
    /**
     * Run the verb on a worker (the readers' `workers` setting, whose
     * script calls `serveVerbs`): the page stays live while it works, and
     * `signal` ends the worker at once, mid-step, so the verb refuses
     * `canceled` and changes nothing. The model is copied to the worker
     * and the result copied back as one step. Read only when the subject
     * is a `Model` and the operands are plain data (another model, a
     * number, a list); one worker serves the verb, whatever `count` says.
     */
    readonly workers?: Workers;
}

/**
 * What a dry run answers when the verb would commit: the verb's own value,
 * and the frame of the model it would leave.
 * @internal
 */
export interface DryRunValue<T> {
    /** The verb's own answer, as a commit would give it. */
    readonly value: T | undefined;
    /** The frame, tessellated when first read. */
    readonly frame: TessellationFrame;
}

/**
 * A dry run's result: the commit's `ok`, `error`, `notices`, `created` and
 * `removed`, with the value and the frame in `value`.
 * @internal
 */
export type DryRunResult<T, C extends string = string> = VerbResult<DryRunValue<T>, C>;

/**
 * Dry-run a verb: `verb(host, run)` is the verb with its operands bound,
 * run here on a copy of `ctx`'s edited mesh.
 * @internal
 */
export async function dryRunVerb<T, C extends string>(
    ctx: MeshVerbContext,
    options: VerbOptions,
    verb: (host: MeshVerbContext, run: VerbRunOptions) => Promise<VerbResult<T, C>>,
): Promise<DryRunResult<T, C>> {
    const definition = definitionToEdit(ctx.sceneGraph, ctx.activePath);
    if (!(definition.geometry instanceof HalfEdgeMesh)) {
        const none = () => ({ vertices: [], halfEdges: [], faces: [] });
        const message = 'This context has no mesh to edit.';
        return { ok: false, error: { code: 'unsupported-geometry' as C, message, kind: refusalKind('unsupported-geometry') }, notices: [], created: none(), removed: none(), became: { faces: [], halfEdges: [], vertices: [], bodies: [] } };
    }
    const copy = definition.geometry.clone();
    // The copy's refusals and sheds are this answer, not news for the
    // host's channels (review).
    quietMeshPostconditionChannels(copy);
    const root = { geometry: copy, sign: definition.sign };
    // The host's edit guard, where it has one (the app's history): a
    // read-only Context refuses the dry run as it refuses the commit.
    const editGuard = (ctx.commandManager as { readonly editGuard?: MeshHistoryEditGuard | null }).editGuard ?? null;
    const host: MeshVerbContext = {
        commandManager: new MeshHistory({ editGuard }),
        formatDistance: ctx.formatDistance,
        sceneGraph: { root: () => root, definitionAt: () => root, activeCamera: () => activeCameraOf(ctx.sceneGraph) },
        activePath: [],
    };
    let mark = -1;
    const result = await verb(host, {
        limits: { signal: options.signal, timeLimit: options.timeLimit },
        sandbox: {
            enter: () => { mark = entityIdMark(); },
            exit: () => { if (mark >= 0) rewindEntityIds(mark); },
        },
    });
    if (!result.ok) return { ...result, value: undefined };
    // Tessellated when first read: a host that wants only the answer, or
    // only the new faces' ids, does not pay for drawing the whole model.
    let frame: TessellationFrame | null = null;
    const value: DryRunValue<T> = {
        value: result.value,
        get frame() {
            return frame ??= kernelTessellation(copy)!.frame({ curvature: false, faceDebug: false, ...options.tessellation });
        },
    };
    return { ...result, value };
}
