/**
 * ADR-108 D8 (ruling 1(b)), Layer 4 — run the imprint after an ordinary
 * operation commits, as part of the same undo step. The store-free half of
 * a host's imprint-on-commit step, so the core verb runner and the tools share
 * one post-step.
 *
 * The operation's own command runs first. When it committed and something
 * near what it made or moved could be crossed, the imprint
 * (`core/half-edge/CommitImprint.ts`) runs as a second `SnapshotCommand`,
 * and the two are folded into ONE undo entry under the operation's name
 * (command manager). Each command is checked by the W13
 * postcondition gate on its own, so an imprint the gate refuses leaves the
 * operation's own result standing.
 *
 * What the person should hear is handed to a {@link VerbNoticeSink}; this
 * module never touches the store.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { SnapshotCommand, restoreCheckpoint } from './MeshCommands';
import { diffIsLocal, innerChangeIndex, type CollectionDelta, type MeshDelta } from './MeshDelta';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { lastStepOf, type Command, type CommandExecutor, type CommandRefusal } from './Command';
import { toleranceContext } from '../ToleranceContext';
import { pointSetDiameter } from '../math/PointSetDiameter';
import { isMeshClosed } from '../half-edge/MeshValidator';
import { invertedShellBesideSheets } from './ShellOrientationNormalizer';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type {
    CommitImprintImpl,
    CommitImprintReport,
    CommitImprintSubject,
    SelfCrossingReport,
} from '../half-edge/CommitImprintCore';
import type { VerbNoticeSink } from '../verbs/VerbNotice';

/**
 * How to imprint after one command.
 * @internal
 */
export interface CommitImprintOptions {
    /** The undo entry's name (the operation's own). */
    name: string;
    /**
     * What the operation made or moved. Default: everything new or moved
     * since `before`, or since the command's before-state when it keeps one
     * (`SnapshotCommand`, `StateChangeCommand`).
     */
    subject?: CommitImprintSubject;
    /** The mesh as the operation found it (`toJSON()`), for the default subject. */
    before?: unknown;
    /**
     * `'drawn'`: the default subject is what the operation ADDED (new
     * half-edges and faces), not the faces on a vertex it split: a line
     * ending on a face's edge does not make that face part of what was
     * drawn. `'moved'` (the default): new or moved vertices too.
     */
    kind?: 'drawn' | 'moved';
    /** Re-render after the imprint changed the mesh. */
    onMeshUpdate?: () => void;
    /** The merged undo entry, when the imprint was folded into the operation's. */
    onGrouped?: (merged: Command) => void;
    /**
     * ADR-108 Layer 4: the operation builds a result from profiles or a
     * path (Loft, Skin, Revolve, Sweep along path, the Developable Brush), and
     * that result may cross itself. Its faces (the default subject's new
     * faces) are checked first (`SelfCrossing.ts`): an open result is cut
     * where it crosses itself, in the same undo step; a closed one, a
     * touch, or one face whose straight lines meet is kept and named with
     * {@link SelfCrossingOptions.hint}.
     */
    selfCrossing?: SelfCrossingOptions;
}

/**
 * How an operation names a self-crossing it keeps.
 * @internal
 */
export interface SelfCrossingOptions {
    /** What to change so it does not cross itself (one sentence). */
    hint: string;
}

/**
 * Where the step's notices go, and how a distance reads in them.
 * @internal
 */
export interface CommitImprintOutput {
    notify: VerbNoticeSink;
    /** Formats a world distance for a message (the app's units). */
    formatDistance: (n: number) => string;
}

/** The last report, for tests and the browser harness. */
let lastReport: CommitImprintReport | null = null;

/**
 * The report of the most recent imprint that ran (`null` before any).
 * @internal
 */
export function lastCommitImprintReport(): CommitImprintReport | null {
    return lastReport;
}

function beforeOf(command: Command, opts: CommitImprintOptions): unknown {
    const peek = (command as { peekBeforeState?: () => unknown }).peekBeforeState;
    return opts.before ?? (typeof peek === 'function' ? peek.call(command) : null);
}

/** Under vitest, the subject read off the delta is compared with the one found by comparing the whole mesh. */
const CHECK_SUBJECT: boolean = KERNEL_SELF_CHECKS;

/**
 * The ids in `delta`'s collection `key` that it adds, or that it changes in
 * place with `changed(inner)` true, in the after-state's order; `null` when
 * the diff did not record where one stands.
 */
function idsOfDelta(delta: CollectionDelta | undefined, changed: ((inner: MeshDelta) => boolean) | null): string[] | null {
    if (!delta) return [];
    if (delta.order) return null;
    const at: [number, string][] = [];
    for (const c of delta.changes) {
        if (c.inner) {
            if (!changed || !changed(c.inner)) continue;
            const i = innerChangeIndex(c, 'forward');
            if (i === undefined) return null;
            at.push([i, c.id]);
        } else if (c.after !== undefined && c.before === undefined) {
            if (c.afterIndex === undefined) return null;
            at.push([c.afterIndex, c.id]);
        }
    }
    return at.sort((x, y) => x[0] - y[0]).map(([, id]) => id);
}

/**
 * `impl.subjectSince(mesh, before)` read off the command's delta, when the
 * command's two states were built from each other by the journal (so the
 * delta costs what the command changed) and the mesh stands at its
 * after-state; `null` otherwise. The vertices it adds or moves, the
 * half-edges and faces it adds, each in the mesh's order.
 */
function subjectFromDelta(command: Command, before: unknown): CommitImprintSubject | null {
    const c = command as { peekAfterState?: () => unknown; readonly resolvedDelta?: MeshDelta | null };
    const after = typeof c.peekAfterState === 'function' ? c.peekAfterState() : null;
    if (!after || !diffIsLocal(before, after)) return null;
    const delta = c.resolvedDelta;
    if (!delta) return null;
    const vertexIds = idsOfDelta(delta.collections.vertices, (inner) => 'position' in inner.values);
    const halfEdgeIds = idsOfDelta(delta.collections.halfEdges, null);
    const faceIds = idsOfDelta(delta.collections.faces, null);
    if (!vertexIds || !halfEdgeIds || !faceIds) return null;
    return { vertexIds, halfEdgeIds, faceIds };
}

function subjectOf(
    impl: CommitImprintImpl, mesh: HalfEdgeMesh, command: Command, opts: CommitImprintOptions, changedSince = false,
): CommitImprintSubject | null {
    if (opts.subject) return opts.subject;
    const before = beforeOf(command, opts);
    if (!before) return null;
    // The command's delta is what it wrote: once the mesh has changed since (the result's
    // crossings cut, `changedSince`), only the mesh says what is new (fuzz hunt 13ba2c012f, run 110).
    const fast = opts.before === undefined && !changedSince ? subjectFromDelta(command, before) : null;
    if (fast && CHECK_SUBJECT) {
        const full = impl.subjectSince(mesh, before);
        for (const key of ['vertexIds', 'halfEdgeIds', 'faceIds'] as const) {
            const x = [...(fast[key] ?? [])], y = [...(full[key] ?? [])];
            if (x.length !== y.length || x.some((id, i) => id !== y[i])) {
                throw new Error(`runCommitImprint: the subject read off the delta differs from the mesh's (${key}: ${x.length} vs ${y.length})`);
            }
        }
    }
    const all = fast ?? impl.subjectSince(mesh, before);
    return opts.kind === 'drawn' ? { halfEdgeIds: all.halfEdgeIds, faceIds: all.faceIds } : all;
}

function notifySelf(
    impl: CommitImprintImpl,
    opts: CommitImprintOptions,
    out: CommitImprintOutput,
    self: SelfCrossingReport | undefined,
): void {
    if (!self || !opts.selfCrossing) return;
    const message = impl.selfCrossingMessage(self, opts.selfCrossing.hint, out.formatDistance);
    if (!message) return;
    if (self.reported.length === 0) {
        out.notify({ level: 'status', code: 'selfCrossing.cut', message });
        return;
    }
    out.notify({ level: 'warning', code: `selfCrossing.${self.reported[0].kind}`, message });
}

/**
 * After `command`, the newest step, committed on `mesh`, imprint what it
 * made or moved, all or nothing: the edit and its imprint land together,
 * or `command` is taken back with them (`CommandExecutor.withdraw`) and
 * the model is as it was before it. Returns `null` when the imprint
 * landed, there was nothing to cut, or the check after the cut refused
 * it (then `command` stands without it, and `out` hears the warning
 * `imprint.not-cut`); otherwise why the imprint could
 * not run (it threw, or `impl` is `null`: its code is not loaded),
 * `command` taken back. A history that
 * cannot take a step back keeps it, and hears through `out` that the
 * crossings were not cut; the answer is then `null`.
 * @internal
 */
export function imprintOrTakeBack(
    impl: CommitImprintImpl | null,
    cm: CommandExecutor,
    mesh: HalfEdgeMesh,
    command: Command,
    opts: CommitImprintOptions,
    out: CommitImprintOutput,
): CommandRefusal | null {
    if (lastStepOf(cm) !== command) return null;
    let refusal: CommandRefusal | null;
    if (!impl) {
        refusal = { kind: 'threw', error: new Error('the commit imprint is not loaded') };
    } else {
        try {
            runCommitImprint(impl, cm, mesh, command, opts, out);
            // No step runs after `command` but the imprint's: a refusal now is the imprint's.
            refusal = cm.lastRefusal();
            // A cut the check after it refuses (it would have left the model
            // invalid) is no answer, and `command` stands without it, with a
            // warning that says so (owner's ruling, 2026-12-31): a solid pushed
            // beside a sheet joined to it keeps the sheet where it was
            // (`OffsetSheetsAside.test.ts`).
            if (refusal?.kind === 'postcondition') {
                out.notify({ level: 'warning', code: 'imprint.not-cut', message: sentences(say('imprint.not-run', { verb: opts.name })) });
                refusal = null;
            }
        } catch (error) {
            refusal = { kind: 'threw', error: error instanceof Error ? error : new Error(String(error)) };
        }
    }
    if (!refusal) return null;
    // The newest step is `command`, or `command` and the imprint folded into one.
    const top = lastStepOf(cm);
    if (cm.withdraw && top) {
        try {
            if (cm.withdraw(top)) return refusal;
        } catch {
            // It could not be undone: it stands, as the notice says.
        }
    }
    out.notify({ level: 'error', code: 'imprint.failed', message: sentences(say('imprint.not-run', { verb: opts.name })) });
    return null;
}

/**
 * After `command` committed on `mesh`, imprint what it made or moved, with
 * the imprint's code already loaded (`impl`). Returns the merged undo entry,
 * or `null` when there was nothing to imprint, `command` is no longer the
 * newest entry, or the gate refused the imprint.
 * @internal
 */
export function runCommitImprint(
    impl: CommitImprintImpl,
    cm: CommandExecutor,
    mesh: HalfEdgeMesh,
    command: Command,
    opts: CommitImprintOptions,
    out: CommitImprintOutput,
): Command | null {
    if (lastStepOf(cm) !== command) return null;
    // An empty Context's first commit: the mesh is that operand, so the
    // imprint welds at its size (operand-first weld, decision 2026-11-11).
    if (toleranceContext.operandFirstArmed) {
        const extent = pointSetDiameter([...mesh.vertices.values()].map((v) => v.position));
        return toleranceContext.withOperand(extent, () => runCommitImprintIn(impl, cm, mesh, command, opts, out));
    }
    return runCommitImprintIn(impl, cm, mesh, command, opts, out);
}

function runCommitImprintIn(
    impl: CommitImprintImpl,
    cm: CommandExecutor,
    mesh: HalfEdgeMesh,
    command: Command,
    opts: CommitImprintOptions,
    out: CommitImprintOutput,
): Command | null {
    const subject = subjectOf(impl, mesh, command, opts);
    if (!subject) return null;
    // ADR-108 Layer 4 — the result crossing itself, looked for first and
    // without changing anything: only a cut needs a command.
    const resultIds = opts.selfCrossing ? [...(subject.faceIds ?? [])] : [];
    const selfFound = resultIds.length > 0 ? impl.findSelfCrossings(mesh, resultIds) : [];
    // A closed result crossing itself is resolved as the union of what it encloses (`SelfUnion.ts`).
    const selfCuts = selfFound.some((c) => c.kind === 'crossing');
    const candidates = impl.hasCandidates(mesh, subject);
    if (!candidates && !selfCuts) {
        if (selfFound.length > 0) {
            const self: SelfCrossingReport = { found: selfFound, cutFaces: 0, reported: selfFound };
            lastReport = { pierces: 0, cutFaces: 0, notes: [], self };
            notifySelf(impl, opts, out, self);
        }
        return null;
    }
    const before = beforeOf(command, opts);
    let report: CommitImprintReport | null = null;
    const imprint = new SnapshotCommand(mesh, () => {
        // The result against itself first; then what it made (pieces
        // included) against the rest of the mesh.
        const self: SelfCrossingReport | undefined = selfCuts
            ? impl.resolveSelfCrossings(mesh, resultIds)
            : selfFound.length > 0 ? { found: selfFound, cutFaces: 0, reported: selfFound } : undefined;
        const now = selfCuts && before && !opts.subject ? subjectOf(impl, mesh, command, opts, true) ?? subject : subject;
        // A cut that closes part of an open surface into a shell wound
        // inside out, with sheets still attached to it (Thingi10K 50108: a
        // face of a sheet pushed in, its walls cut where they cross the
        // sheet), is not kept: no orientation pass can turn that shell
        // alone. The operation's own result stands.
        const open = !isMeshClosed(mesh);
        let r: CommitImprintReport = impl.hasCandidates(mesh, now)
            ? impl.imprintCommitted(mesh, now)
            : { pierces: 0, cutFaces: 0, notes: [] };
        const start = imprint.peekBeforeState(); // the imprint's own before-state: nothing to copy
        const undone = open && start !== null && (r.pierces > 0 || r.cutFaces > 0 || (r.joins ?? 0) > 0) && invertedShellBesideSheets(mesh);
        if (undone) {
            restoreCheckpoint(mesh, start);
            r = { pierces: 0, cutFaces: 0, notes: [{ faceId: '', reason: 'closes-inside-out', message: sentences(say('imprint.closes-inside-out')) }] };
        }
        if (self && !undone) r.self = self;
        report = r;
    }, `${opts.name} (imprint)`);
    if (!cm.execute(imprint)) return null;
    const merged = cm.groupTop(2, opts.name);
    lastReport = report;
    if (merged) opts.onGrouped?.(merged);
    const done = report as CommitImprintReport | null;
    if (done && done.notes.length > 0) {
        const n = done.notes[0];
        out.notify({
            level: 'warning',
            code: `imprint.${n.reason}`,
            message: `${sentences(say('imprint.crossing-not-cut'))} ${n.message}`,
        });
    } else if (done) {
        notifySelf(impl, opts, out, done.self);
    }
    const selfCut = (done?.self?.cutFaces ?? 0) > 0 || (done?.self?.resolved ?? 0) > 0;
    if (done && (done.pierces > 0 || done.cutFaces > 0 || (done.joins ?? 0) > 0 || selfCut)) opts.onMeshUpdate?.();
    return merged;
}
