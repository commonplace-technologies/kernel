/**
 * The verb runner's kernel half (plan 132 step 3b): a verb's result and
 * error types, and {@link runVerb}, which loads the verb's chunks, runs
 * its body as one step through a {@link CommandExecutor} (so the W13
 * gate checks it), runs the imprint-on-commit post-step, and reports the
 * ids it made and removed. It knows one mesh and an executor, nothing of
 * the document: the scene half (host code, the active Context and
 * its path) stays in the app.
 * @internal
 */
import { withModelTolerances } from '../ModelTolerances';
import { checkWorkNow, withWorkLimits, workStopped, WorkStopped, type WorkLimits } from '../WorkLimits';
import { lastStepOf, type Command, type CommandExecutor, type CommandRefusal } from '../commands/Command';
import { SnapshotCommand } from '../commands/MeshCommands';
import { getMeshPostconditionStatus, isMeshPostconditionQuiet } from '../commands/MeshPostconditionGate';
import {
    imprintOrTakeBack,
    type CommitImprintOptions,
} from '../commands/CommitImprintStep';
import { commitImprintImplOrNull, loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadCoincidentFaces } from '../half-edge/CoincidentFacesCore';
import { loadPinchedLoops } from '../half-edge/PinchedLoopsCore';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { entityIdMark, rewindEntityIds } from '../half-edge/EntityId';
import { NonManifoldRejection } from '../half-edge/NonManifoldRejection';
import { addedSince, markPresence, type PresenceMark } from '../half-edge/PresenceMark';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import type { VerbNotice } from './VerbNotice';
import { refusalKind, type Refusal } from '../kernelShapes';
import { isSaid, say, sentences, type RenderOptions, type Said } from '../messages/say';
import { recordFaceLineage } from '../half-edge/FaceLineage';
import { becameNothing, geometryWritesOf, readBecame, readBodyLines, type VerbBecame, type VerbOperandIds } from './VerbBecame';
import type { MeshDelta } from '../commands/MeshDelta';
import { updateBodies } from '../half-edge/BodyIndex';

/**
 * What a verb runs on, besides its mesh: the executor its step goes
 * through and how a distance reads in a message.
 * @internal
 */
export interface VerbHost {
    /** Runs the verb's step: the app's command manager, or a headless executor. */
    readonly commandManager: CommandExecutor;
    /** How a distance reads in a message (the app's units). Default: the number. */
    readonly formatDistance?: (n: number) => string;
}

/**
 * A Context's definition as a verb reads it: its geometry, and whether it
 * is a void (`'-1'`); a host with one solid mesh leaves `sign` out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbDefinition {
    /** The definition's geometry: the mesh a verb edits. */
    readonly geometry: unknown;
    /** `'-1'` when the definition is a void; absent or `'+1'` for a solid. */
    readonly sign?: string;
}

/**
 * The document a verb edits, read structurally (ADR-037: the kernel does
 * not import the scene): the definition at a path,
 * the root, and the active camera a drawn entity's lineage records. The
 * app's scene graph satisfies it as it stands; a host with one mesh
 * answers the root for every path.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbDocument {
    /** The root definition. */
    root(): VerbDefinition;
    /** The definition at `path` from the root. */
    definitionAt(path: unknown[]): VerbDefinition | undefined;
    /** The active camera a drawn entity's lineage records. */
    activeCamera(): {
        /** The camera's id. */
        readonly id: string;
        /** `'saved'` for a camera saved in the document. A drawn entity records only a saved camera. */
        readonly persistence?: string;
    } | undefined;
}

/**
 * The definition a verb in `doc` edits at `path`: the one there, else the
 * root.
 * @internal
 */
export function definitionToEdit(doc: VerbDocument, path: readonly unknown[]): VerbDefinition {
    return doc.definitionAt([...path]) ?? doc.root();
}

/**
 * The document's active camera.
 * @internal
 */
export function activeCameraOf(doc: VerbDocument): { readonly id: string; readonly persistence?: string } | undefined {
    return doc.activeCamera();
}

/**
 * Where a mesh verb runs: the executor, the document, and the path from
 * its root to the Context being edited (empty edits the root). The app's
 * verb context narrows it to the scene's own types.
 * @internal
 */
export interface MeshVerbContext extends VerbHost {
    /** The document the verb edits. */
    readonly sceneGraph: VerbDocument;
    /** The open Contexts from the root down; empty edits the root. */
    readonly activePath: readonly unknown[];
}

/**
 * The mesh a verb edits: the half-edge geometry at the context's path. Throws
 * {@link VerbOperandError} when it has none.
 * @internal
 */
export function activeMesh(ctx: MeshVerbContext): HalfEdgeMesh {
    const geometry = definitionToEdit(ctx.sceneGraph, ctx.activePath).geometry;
    if (!(geometry instanceof HalfEdgeMesh)) {
        throw new VerbOperandError(say('unsupported-geometry'));
    }
    return geometry;
}

/**
 * The codes every verb may return, whatever it does: operands that do not parse (`invalid-operands`), a step the
 * postcondition gate refused (`postcondition-refused`), a Context the
 * host keeps read-only (`read-only-context`), a step the executor did
 * not keep for no stated reason (`not-committed`), a chunk that did not
 * load (`load-failed`), a part of the kernel the step needs still
 * loading (`loading`: the same call works in a moment), a result the
 * step could not build (`cannot-build`: its message says what to try),
 * a distance of zero where the step needs one (`zero-distance`), a host with no editable mesh
 * (`unsupported-geometry`), a kernel failure no verb rule names
 * (`threw`), and a verb the caller stopped: by its signal (`canceled`)
 * or its time limit (`timed-out`), or one that ran on a worker while the
 * model changed on the page (`model-changed`), with the model as it was.
 * Each public verb adds its own (`verbCodes.ts`).
 * @internal
 */
export const GENERAL_REFUSALS = [
    'invalid-operands',
    'postcondition-refused',
    'read-only-context',
    'not-committed',
    'load-failed',
    'loading',
    'cannot-build',
    'zero-distance',
    'unsupported-geometry',
    'threw',
    'canceled',
    'timed-out',
    'model-changed',
] as const;

/**
 * One of {@link GENERAL_REFUSALS}.
 * @internal
 */
export type GeneralRefusalCode = (typeof GENERAL_REFUSALS)[number];

/**
 * A verb's list of refusals that covers every member of the kernel
 * union `U` it passes through: `refusalsCovering<U>()([...])` does not
 * compile while a member of `U` is missing from the list.
 * @internal
 */
export function refusalsCovering<U extends string>() {
    return <const L extends readonly string[]>(
        list: L & ([Exclude<U, L[number] | GeneralRefusalCode>] extends [never] ? unknown : { missing: Exclude<U, L[number] | GeneralRefusalCode> }),
    ): L => list;
}

/**
 * What a verb with the declared refusals `Codes` resolves to.
 * @internal
 */
export type VerbOutcome<T, Codes extends readonly string[]> = Promise<VerbResult<T, Codes[number] | GeneralRefusalCode>>;

/**
 * Why a verb did not change the model. `code` is a stable tag, one of
 * the verb's declared refusals (`C`) or {@link GENERAL_REFUSALS}: a
 * kernel rejection's own `reason` where the verb declares it, else
 * `threw`. `message` is a sentence a host can show as it stands: a
 * {@link Refusal}, with what the gate and a throw add.
 * @internal
 */
export interface VerbError<C extends string = string> extends Refusal<C> {
    /** The reason, as a stable code to branch on. */
    readonly code: C;
    /** The reason, in one plain sentence a host may show. */
    readonly message: string;
    /** The validator rules the gate found broken, for `postcondition-refused`. */
    readonly violations?: readonly string[];
    /** For Fold's `contact`: the faces that would pass through each other, by id. */
    readonly touchingFaceIds?: readonly string[];
    /**
     * For `too-far`: every amount the call can stop at, nearest first,
     * signed as the call's own amount and in its unit: a distance in model
     * units for a push or a move, an angle in degrees for a turn. A call
     * with exactly a stop builds; one short of the first builds as it
     * always has; one between two stops, or past the last, is refused. A
     * host stops a drag at each stop, and a typed number at the nearest
     * stop short of it (a push past the back of a whole lone part stops at
     * its back; a round wall pushed past its axis stops at the axis; the
     * side of a screw thread stops where its groove is full, or its ridge
     * gone).
     */
    readonly stops?: readonly number[];
    /**
     * For `threw`: the tag of what threw inside the kernel, or its internal
     * text when it had no tag. For bug reports; not a refusal code and not
     * for people to read, and it may change in any release.
     */
    readonly cause?: string;
}

/** A {@link VerbError} before the runner settles its code and so its kind. */
/** @internal */
export type UnkindedError = Omit<VerbError, 'kind'> & { readonly kind?: VerbError['kind'] };

/**
 * Kernel entity ids, by kind.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export interface VerbEntityIds {
    /** Vertex ids. */
    readonly vertices: readonly string[];
    /** Half-edge ids. */
    readonly halfEdges: readonly string[];
    /** Face ids. */
    readonly faces: readonly string[];
}

/**
 * What a verb did: done (`ok` true, with its `value`) or refused (`ok`
 * false, with its `error`). Testing `ok` tells TypeScript which: after
 * `if (r.ok)`, `r.value` is there; after `if (!r.ok)`, `r.error` is.
 * `created` / `removed` compare the edited mesh's ids before and after
 * the whole undo step (the imprint included); a refusal created and
 * removed nothing.
 * @internal
 */
export type VerbResult<T = undefined, C extends string = string> =
    | {
        /** The verb changed the model. */
        readonly ok: true;
        /** The verb's own answer (e.g. counts). */
        readonly value: T;
        /** Never set when the verb changed the model. */
        readonly error?: undefined;
        /** What the verb has to say about what it did, in order. */
        readonly notices: readonly VerbNotice[];
        /** The ids the change made. */
        readonly created: VerbEntityIds;
        /** The ids the change removed. */
        readonly removed: VerbEntityIds;
        /**
         * What became of each face the change cut, merged, made or removed.
         * @experimental
         */
        readonly became: VerbBecame;
    }
    | {
        /** The verb did not change the model. */
        readonly ok: false;
        /** Never set when the verb did not change the model. */
        readonly value?: undefined;
        /** Why the verb did not change the model. */
        readonly error: VerbError<C>;
        /** What the verb has to say about what it did, in order. */
        readonly notices: readonly VerbNotice[];
        /** The ids the change made. */
        readonly created: VerbEntityIds;
        /** The ids the change removed. */
        readonly removed: VerbEntityIds;
        /**
         * What became of each face the change cut, merged, made or removed.
         * @experimental
         */
        readonly became: VerbBecame;
    };

/**
 * A verb's refusal of its operands, before anything runs.
 * @internal
 */
export class VerbOperandError extends Error {
    readonly code: string;
    /** The refusal as raised from the catalog (`say`), when it was: its sentence is written at the boundary. */
    readonly said: Said | null;
    /** Internal text behind the refusal, for bug reports; the result carries it as `cause`. */
    readonly internal: string | undefined;
    /** For Fold's `contact`: the faces that would pass through each other; the result carries them as `touchingFaceIds`. */
    readonly touchingFaceIds: readonly string[] | undefined;
    /** For `too-far`: every amount the call can stop at; the result carries them as `stops`. */
    readonly stops: readonly number[] | undefined;
    constructor(message: string | Said, code: string = 'invalid-operands', internal?: string, touchingFaceIds?: readonly string[], stops?: readonly number[]) {
        super(isSaid(message) ? sentences(message) : message);
        this.name = 'VerbOperandError';
        this.code = isSaid(message) ? message.code : code;
        this.said = isSaid(message) ? message : null;
        this.internal = internal;
        this.touchingFaceIds = touchingFaceIds;
        this.stops = stops;
    }
}

type IdSets = { v: Set<string>; h: Set<string>; f: Set<string> };

function idsOf(mesh: HalfEdgeMesh | undefined): IdSets | null {
    if (!mesh) return null;
    return { v: new Set(mesh.vertices.keys()), h: new Set(mesh.halfEdges.keys()), f: new Set(mesh.faces.keys()) };
}

const none = (): VerbEntityIds => ({ vertices: [], halfEdges: [], faces: [] });

/**
 * What a verb's mesh held before its body ran, for the result's
 * `created` and `removed`: a presence mark per map (`PresenceMark.ts`),
 * which reads when each entity entered its map instead of copying every
 * id of the model first (that copy and the filter after it were a tenth
 * of a push on a 10k-face model, scale bench 2026-11-25). Under vitest
 * the ids are copied as well and the two answers compared.
 */
interface IdsBefore {
    mesh: HalfEdgeMesh;
    marks: { v: PresenceMark; h: PresenceMark; f: PresenceMark };
    copy: IdSets | null;
}

function idsBefore(mesh: HalfEdgeMesh | undefined): IdsBefore | null {
    if (!mesh) return null;
    return {
        mesh,
        marks: { v: markPresence(mesh, 'vertices'), h: markPresence(mesh, 'halfEdges'), f: markPresence(mesh, 'faces') },
        copy: KERNEL_SELF_CHECKS ? idsOf(mesh) : null,
    };
}

function release(before: IdsBefore | null): void {
    if (!before) return;
    before.marks.v.release();
    before.marks.h.release();
    before.marks.f.release();
}

function diffOfSets(before: IdSets, after: IdSets): { created: VerbEntityIds; removed: VerbEntityIds } {
    const added = (a: Set<string>, b: Set<string>) => [...b].filter((id) => !a.has(id));
    return {
        created: { vertices: added(before.v, after.v), halfEdges: added(before.h, after.h), faces: added(before.f, after.f) },
        removed: { vertices: added(after.v, before.v), halfEdges: added(after.h, before.h), faces: added(after.f, before.f) },
    };
}

function diff(
    before: IdsBefore | null,
    mesh: HalfEdgeMesh | undefined,
): { created: VerbEntityIds; removed: VerbEntityIds } {
    if (!before || !mesh || mesh !== before.mesh) return { created: none(), removed: none() };
    const { v, h, f } = before.marks;
    const ids = <T extends { id: string }>(xs: T[]) => xs.map((x) => x.id);
    const out = {
        created: { vertices: ids(addedSince(mesh, 'vertices', v)), halfEdges: ids(addedSince(mesh, 'halfEdges', h)), faces: ids(addedSince(mesh, 'faces', f)) },
        removed: { vertices: v.removed(), halfEdges: h.removed(), faces: f.removed() },
    };
    if (before.copy) {
        const want = diffOfSets(before.copy, idsOf(mesh)!);
        if (JSON.stringify(want) !== JSON.stringify(out)) {
            throw new Error(`runVerb: the ids read off the presence marks differ from a copy of the ids (${JSON.stringify(out)} vs ${JSON.stringify(want)})`);
        }
    }
    return out;
}

/**
 * The typed error for an `execute` that did not commit.
 * @internal
 */
export function errorOfRefusal(name: string, refusal: CommandRefusal | null, opts: RenderOptions = {}): UnkindedError {
    if (!refusal) return errorOfSaid(say('not-committed', { verb: name }), opts);
    switch (refusal.kind) {
        case 'postcondition':
            return { ...errorOfSaid(say('postcondition-refused', { verb: name }), opts), violations: refusal.refusal.freshViolations };
        case 'read-only':
            return errorOfSaid(say('read-only-context', { verb: name }), opts);
        case 'threw':
            return errorOfThrow(refusal.error, opts, name);
    }
}

/** A refusal raised from the catalog, its sentence written as `opts` asks. */
function errorOfSaid(said: Said, opts: RenderOptions): UnkindedError {
    return { code: said.code, message: sentences(said, opts) };
}

/** What a throw says in its own words: internal text, for bug reports and notices. */
function thrownText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function errorOfThrow(error: unknown, opts: RenderOptions = {}, verbName = 'The step'): UnkindedError {
    if (error instanceof WorkStopped) return errorOfStop(verbName, error, opts);
    if (error instanceof VerbOperandError) {
        const said = error.said ? errorOfSaid(error.said, opts) : { code: error.code, message: error.message };
        return {
            ...said,
            ...(error.touchingFaceIds?.length ? { touchingFaceIds: error.touchingFaceIds } : {}),
            ...(error.stops?.length ? { stops: error.stops } : {}),
            ...(error.internal === undefined ? {} : { cause: error.internal }),
        };
    }
    // The non-manifold policy's refusal (ADR-034): one public code; the
    // policy's own tag (`manifold-edge`, …) stays in `cause`.
    if (error instanceof NonManifoldRejection) {
        return { code: 'non-manifold', message: error.message, ...(error.result.tag ? { cause: error.result.tag } : {}) };
    }
    const reason = (error as { reason?: unknown } | null)?.reason;
    if (typeof reason === 'string') return { code: reason, message: thrownText(error) };
    // A failure no refusal names: the person reads the catalog's sentence,
    // and the internal text goes to `cause`, for bug reports.
    return { ...errorOfSaid(say('threw'), opts), cause: thrownText(error) };
}

/** The refusal of a verb its caller stopped. */
function errorOfStop(verb: string, stop: WorkStopped, opts: RenderOptions): UnkindedError {
    return stop.reason === 'canceled'
        ? errorOfSaid(say('canceled', { verb }), opts)
        : errorOfSaid(say('timed-out', { verb, seconds: (stop.timeLimit ?? 0) / 1000 }), opts);
}

/** A verb's own refusal: one it states itself, rather than a kernel throw it did not catch. */
function isOwnRefusal(error: unknown): boolean {
    return error instanceof VerbOperandError;
}

const GENERAL = new Set<string>(GENERAL_REFUSALS);

/** How the host writes what a person reads. */
const rendering = (ctx: VerbHost): RenderOptions => ({ formatDistance: ctx.formatDistance });

/**
 * `error` as the verb's contract states it: a code
 * the verb declares, or a general one, is kept; any other is reported as
 * `threw`, its own tag kept as `cause`. Under the test runner a refusal
 * the verb states itself but does not declare throws, so the list beside
 * the verb cannot fall behind what its tests reach.
 */
function declared(spec: { name: string; codes?: readonly string[] }, error: UnkindedError, own: boolean): VerbError {
    if (!spec.codes || GENERAL.has(error.code) || spec.codes.includes(error.code)) return { ...error, kind: refusalKind(error.code) };
    if (own && KERNEL_SELF_CHECKS) {
        throw new Error(`${spec.name}: the refusal code '${error.code}' is not among the verb's declared refusals; add it to the verb's list.`);
    }
    return { ...error, code: 'threw', kind: refusalKind('threw'), cause: error.code };
}

/**
 * The verb's own work: run its command(s) through the host's executor and
 * say whether the step committed. Return `false` when an `execute` did
 * not commit; the runner reads the reason from the command manager.
 * `imprint`, when returned, replaces the spec's imprint options for this
 * run (a verb that learns only from the step whether a check applies);
 * the spec must name an imprint, so its code loads before the step.
 * `checked` is what the spec's `check` returned.
 * @internal
 */
export type VerbBody<T, P = undefined> = (notify: (notice: VerbNotice) => void, checked: P) => {
    committed: boolean;
    value?: T;
    imprint?: VerbSpec<T>['imprint'];
};

/**
 * How {@link runVerb} runs one verb.
 * @internal
 */
export interface VerbSpec<T, C extends string = string, P = undefined> {
    /** The undo entry's name, e.g. `Erase`. */
    name: string;
    /** Kernel chunks to load before anything runs (`loadEraseLane`, …). */
    load?: ReadonlyArray<() => Promise<unknown>>;
    /** The mesh the verb edits, for `created` / `removed` and the imprint. */
    mesh?: HalfEdgeMesh;
    /**
     * The ids of the faces and half-edges the verb took in from another
     * mesh (a Boolean's other solid), read after the body: they are named
     * in `became` as entities from before, and each line says which of its
     * sources they were (`fromOther`).
     */
    operands?: () => VerbOperandIds | null;
    /**
     * Imprint what the step made or moved, as the tools do after they
     * commit. Needs `mesh`.
     */
    imprint?: Omit<CommitImprintOptions, 'name' | 'onGrouped' | 'onMeshUpdate'>;
    /**
     * The refusal codes this verb may return besides {@link GENERAL_REFUSALS}.
     * Given, any other code is reported as `threw`.
     */
    codes?: readonly C[];
    /**
     * The verb's checks of its operands against the model, before it builds
     * anything: resolve the ids, apply the operand rules, plan what needs no
     * amount. Throws {@link VerbOperandError} for a refusal; reads the model,
     * never changes it. A commit runs it first and hands its answer to
     * `body`; {@link VerbRunOptions.checkOnly} runs it alone (`canRun`).
     */
    check?: () => P;
    body: VerbBody<T, P>;
    /**
     * Notices read off what the committed step made, its imprint included
     * (a draw verb's `point-touch`). Reads the model, never changes it.
     */
    notice?: (created: VerbEntityIds) => VerbNotice | null;
}

/**
 * How a verb is run: committed (the default), or its checks alone.
 * @internal
 */
export interface VerbRunOptions {
    /**
     * Run only the verb's checks (its spec's `check`): the chunks load, the
     * operands are resolved and checked, and nothing is built or changed.
     * Resolves `ok` with no value when they pass.
     */
    checkOnly?: boolean;
    /**
     * A dry run's hooks (`verbs/DryRun.ts`): `enter`
     * just before the checks and the body, `exit` just after the result is
     * made. Everything between runs synchronously (the chunks, the imprint
     * included, load before `enter`), so what the dry run does to shared
     * state there (the entity-id counter) no other code sees.
     */
    sandbox?: { enter(): void; exit(): void };
    /**
     * What stops the verb part-way (`WorkLimits.ts`): a signal, read
     * before the step and at its checkpoints, and a time limit, counted
     * from the start of the step. A stopped verb refuses `canceled` or
     * `timed-out` and leaves the model as it was.
     */
    limits?: WorkLimits;
}

/**
 * Run one verb: load its chunks, run its checks and its body, imprint,
 * and report. Never throws for a refusal: an operand the verb rejects, a
 * kernel rejection, a gate refusal and a read-only Context all come back
 * as `{ ok: false, error }` with the model unchanged.
 * @internal
 */
export async function runVerb<T, C extends string = string, P = undefined>(
    ctx: VerbHost,
    spec: VerbSpec<T, C, P>,
    run: VerbRunOptions = {},
): Promise<VerbResult<T, C | GeneralRefusalCode>> {
    const notices: VerbNotice[] = [];
    const notify = (n: VerbNotice) => { notices.push(n); };
    const fail = (error: UnkindedError, own = false): VerbResult<T, C | GeneralRefusalCode> => {
        // A stop that code inside the verb caught and answered with some
        // other failure (a retry's refusal, a fallback's) is still why the
        // verb did not finish.
        const stop = workStopped();
        return stop ? failed(errorOfStop(spec.name, stop, rendering(ctx)), false) : failed(error, own);
    };
    const failed = (error: UnkindedError, own: boolean): VerbResult<T, C | GeneralRefusalCode> => ({
        ok: false,
        error: declared(spec, error, own) as VerbError<C | GeneralRefusalCode>,
        notices,
        created: none(),
        removed: none(),
        became: becameNothing(),
    });
    try {
        // The validator's lazily loaded rules (32, 36) too: until they
        // load they report no problem, and the step's postcondition check
        // would pass a model they refuse.
        await Promise.all([...(spec.load ?? []), loadPinchedLoops, loadCoincidentFaces].map((load) => load()));
        // Everything the step can need is loaded before it runs: a load
        // that fails after the commit could not leave the model unchanged.
        // A body may name its own imprint (`outcome.imprint`) only in place
        // of the spec's, so the spec's loads it; a dry run loads it whatever
        // the spec says: nothing may load after `enter`.
        if ((spec.imprint || run.sandbox) && !run.checkOnly) await loadCommitImprint();
    } catch (error) {
        return fail({ code: 'load-failed', message: thrownText(error) });
    }
    // Everything from here runs synchronously under the subject model's own
    // tolerances, and the ones in force before come back after
    // (`ModelTolerances.ts`): two models edited in turn each keep theirs.
    // The limits hold over the synchronous part, the step's own clock
    // starting here (`WorkLimits.ts`); a signal fired while the chunks
    // loaded stops the verb before anything runs.
    return withModelTolerances(spec.mesh, () => withWorkLimits(run.limits, (): VerbResult<T, C | GeneralRefusalCode> => {
        try {
            checkWorkNow();
        } catch (error) {
            return fail(errorOfThrow(error, rendering(ctx)));
        }
        if (run.checkOnly) {
            // A check may build on a scratch mesh (Offset's wall reading), and
            // keeps nothing: the ids it drew are put back, so asking leaves
            // the next edit's ids as they were (review).
            // The check runs synchronously, so no other code drew one between.
            const mark = entityIdMark();
            try {
                spec.check?.();
            } catch (error) {
                return fail(errorOfThrow(error, rendering(ctx)), isOwnRefusal(error));
            } finally {
                rewindEntityIds(mark);
            }
            // A check has no value: `canRun` reads only `ok` and `error`.
            return { ok: true, value: undefined as T, notices, created: none(), removed: none(), became: becameNothing() };
        }
        run.sandbox?.enter();
        // The body index catches up with any write since the last edit, so it
        // holds the model as it is before this one (`BodyIndex.ts`).
        if (spec.mesh) updateBodies(spec.mesh);
        const before = idsBefore(spec.mesh);
        try {
            // Every cut, merge and build the step and its imprint make is noted
            // while it runs (`FaceLineage.ts`), and read into `became` after.
            // The step's change to the model's saved form, read for the faces
            // it moved or reshaped (`reshaped`).
            const step: { delta: MeshDelta | null } = { delta: null };
            const stepBefore = spec.mesh ? stepOrNull(ctx.commandManager) : null;
            const { value: result, log } = recordFaceLineage(() => runVerbBody(ctx, spec, notices, notify, before, fail, step));
            if (!result.ok || !spec.mesh) return result;
            const operands = spec.operands?.() ?? null;
            const lines = readBecame(spec.mesh, log, result.created, result.removed, operands, geometryWritesOf(step.delta));
            const became = { ...lines, bodies: readBodyLines(updateBodies(spec.mesh), lines.faces) };
            // The history chains each step's `became` (`BecameSince.ts`).
            const committed = stepOrNull(ctx.commandManager);
            if (committed && committed !== stepBefore) ctx.commandManager.noteBecame?.(committed, became);
            return { ...result, became };
        } finally {
            release(before);
            run.sandbox?.exit();
        }
    }));
}

/**
 * A committed step on a model too large for the write-time check says so:
 * the step stands, but nothing refused it had it broken the model.
 */
function noteUncheckedCommit(mesh: HalfEdgeMesh, notify: (n: VerbNotice) => void): void {
    if (isMeshPostconditionQuiet(mesh)) return;
    const status = getMeshPostconditionStatus(mesh);
    if (status.reason !== 'vertex-cap' && status.reason !== 'cost-budget') return;
    notify({ level: 'warning', ...errorOfSaid(say('postcondition-skipped', { reason: status.reason }), {}) });
}

/** Synchronous: everything it can need was loaded before it runs. */
function runVerbBody<T, C extends string, P>(
    ctx: VerbHost,
    spec: VerbSpec<T, C, P>,
    notices: VerbNotice[],
    notify: (n: VerbNotice) => void,
    before: IdsBefore | null,
    fail: (error: UnkindedError, own?: boolean) => VerbResult<T, C | GeneralRefusalCode>,
    step: { delta: MeshDelta | null },
): VerbResult<T, C | GeneralRefusalCode> {
    let outcome: ReturnType<VerbBody<T, P>>;
    const previous = spec.mesh ? stepOrNull(ctx.commandManager) : null;
    try {
        const checked = (spec.check ? spec.check() : undefined) as P;
        outcome = spec.body(notify, checked);
    } catch (error) {
        return fail(errorOfThrow(error, rendering(ctx)), isOwnRefusal(error));
    }
    if (!outcome.committed) {
        const refusal = ctx.commandManager.lastRefusal();
        return fail(errorOfRefusal(spec.name, refusal, rendering(ctx)), refusal?.kind === 'threw' && isOwnRefusal(refusal.error));
    }
    // `outcome.imprint` replaces the spec's; a body may not imprint when
    // its spec does not, since the code would load after the commit.
    const imprint = spec.imprint ? outcome.imprint ?? spec.imprint : outcome.imprint;
    const mesh = spec.mesh;
    const committed: Command | null = mesh ? stepOrNull(ctx.commandManager) : null;
    // Only a step this verb pushed: a body that commits nothing new leaves
    // the last one another edit's.
    const own = committed && committed !== previous ? committed : null;
    if (own) step.delta = deltaOf(own);
    const done = (): VerbResult<T, C | GeneralRefusalCode> => {
        if (mesh) noteUncheckedCommit(mesh, notify);
        const changes = diff(before, mesh);
        const after = spec.notice?.(changes.created);
        if (after) notify(after);
        // A committed body gives its value (every verb's body does; typing
        // `VerbBody` to say so is the follow-up that removes this cast).
        return { ok: true, value: outcome.value as T, notices, ...changes, became: becameNothing() };
    };
    if (!imprint || !mesh || !own) return done();
    // The step has committed: from here on nothing may load, and nothing
    // may throw out of the runner. The imprint is a step of its own,
    // merged into the verb's undo entry when it commits. The edit and its
    // imprint are one step: when the imprint cannot run, or the check
    // after it refuses it, the verb's own step is taken back and the verb
    // refuses, the model as it was.
    // A body that names an imprint its spec does not declare never loaded
    // its code: that is a fault of the verb, and the step goes back.
    const impl = spec.imprint ? commitImprintImplOrNull() : null;
    const refusal = spec.imprint
        ? imprintOrTakeBack(impl, ctx.commandManager, mesh, own, { ...imprint, name: spec.name }, {
            notify,
            formatDistance: ctx.formatDistance ?? ((n) => String(n)),
        })
        : undeclaredImprint(ctx, own, spec.name, notify);
    if (!refusal) return done();
    if (refusal.kind === 'threw') return fail(errorOfThrow(refusal.error, rendering(ctx)));
    return fail({ ...errorOfRefusal(spec.name, refusal, rendering(ctx)), cause: 'imprint' });
}

/** A body's imprint its spec did not declare: the verb's step `own` goes back, as an imprint that could not run. */
function undeclaredImprint(ctx: VerbHost, own: Command, name: string, notify: (n: VerbNotice) => void): CommandRefusal | null {
    const cm = ctx.commandManager;
    try {
        if (cm.withdraw?.(own)) return { kind: 'threw', error: new Error(`${name} imprinted without declaring it`) };
    } catch {
        // It could not be undone: it stands, as the notice says.
    }
    notify({ level: 'error', code: 'imprint.failed', message: sentences(say('imprint.not-run', { verb: name })) });
    return null;
}

/** The newest step, or `null` from an executor that cannot say. */
function stepOrNull(executor: CommandExecutor): Command | null {
    return typeof executor.lastStep === 'function' ? lastStepOf(executor) : null;
}

/** A step's change to the model's saved form, when it keeps one (`SnapshotCommand`, `StateChangeCommand`). */
function deltaOf(command: Command): MeshDelta | null {
    return (command as { readonly resolvedDelta?: MeshDelta | null }).resolvedDelta ?? null;
}

/**
 * Run a verb whose whole change is one closure on one mesh, as one
 * {@link SnapshotCommand}. The closure may throw a typed kernel rejection;
 * it comes back as the result's `error`.
 * @internal
 */
export function runMeshVerb<T, C extends string = string, P = undefined>(
    ctx: VerbHost,
    spec: Omit<VerbSpec<T, C, P>, 'body' | 'mesh'> & { mesh: HalfEdgeMesh; mutate: (mesh: HalfEdgeMesh, checked: P, notify: (n: VerbNotice) => void) => T },
    run: VerbRunOptions = {},
): Promise<VerbResult<T, C | GeneralRefusalCode>> {
    const { mutate, ...rest } = spec;
    return runVerb<T, C, P>(ctx, {
        ...rest,
        body: (notify, checked) => {
            let value: T | undefined;
            const committed = ctx.commandManager.execute(new SnapshotCommand(spec.mesh, () => { value = mutate(spec.mesh, checked, notify); }, spec.name));
            return { committed, value };
        },
    }, run);
}
