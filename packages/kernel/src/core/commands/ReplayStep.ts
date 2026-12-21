/**
 * Undo and redo written into the mesh rather than loaded
 * whole. Loaded off first paint (`loadReplayStep` in host code,
 * which hands in the mesh's side: `replayIntoMesh` and the mesh's change
 * journal). This module decides when a step may replay, works out the
 * records a delta sets and removes, and checks the result under vitest.
 *
 * When: a step replays only if the mesh stands exactly at the state it
 * starts from. Each mesh's change journal (ADR-120) is read at every step
 * ({@link markStep}), which remembers the token the step left the mesh
 * at; while the journal records no write, the mesh is still there
 * ({@link standsAt}). Any write between steps (a preview, a test editing
 * the mesh directly) and the step loads its state whole, as before.
 * @internal
 */
import type { IGeometryKernel } from '../IGeometryKernel';
import { perfMark } from '../diagnostics/PerfInstrumentation';
import { applyMeshDelta, indexedRecord, innerChangeIndex, jsonEqual, MeshDeltaMismatch, type EntityRecord, type MeshDelta } from './MeshDelta';
import { report } from './KernelCheckpoint';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { replayDelta, SnapshotCommand, StateChangeCommand } from './MeshCommands';
import type { Command } from './Command';

/**
 * What a delta does to one collection, read as records: those it sets (as
 * they are after it), the ids it removes, and whether the order must be
 * checked (it adds records, or reorders the kept ones). A value or a
 * nested object is named with nothing itemized: its reader reads it whole.
 * @internal
 */
export interface TouchedRecords {
    readonly set: Map<string, EntityRecord>;
    readonly removed: Set<string>;
    reorder: boolean;
}

/** A reader of a mesh's change journal (`KernelJournal.listen`), as far as this module reads it. */
interface JournalReader {
    read(): { readonly untracked: boolean; readonly entities: readonly unknown[] };
}

/**
 * The mesh's side, handed in by the loader (this module may not import it).
 * @internal
 */
export interface MeshSide {
    /** Write the records into the mesh (`replayIntoMesh`); `false` declines. */
    into(kernel: IGeometryKernel, target: unknown, changes: Readonly<Record<string, TouchedRecords>>): boolean;
    /** The kernel's change journal, or `null` (not a mesh, or one built with the journal off). */
    journal(kernel: unknown): { listen(): JournalReader } | null;
    /**
     * Plan 070 slice 8 — the kernel's checkpoint built from `prev` and the
     * entities written since (`checkpointFrom`), or `null` (not a mesh).
     */
    checkpoint(kernel: unknown, prev: unknown, written: readonly unknown[], since?: number): unknown;
    /**
     * The kernel's insertion serial now (`insertionSerial`): read with the
     * journal, it tells the next checkpoint which entities entered since.
     */
    serial(): number;
    /**
     * The kernel stands exactly at `token` (`adoptLoaded`): the next
     * checkpoint is patched from it by index, not walked.
     */
    adopted?(kernel: unknown, token: unknown): void;
    /**
     * Put the kernel at `target` from its journal when a restore point at
     * `target` was marked (`restoreFromJournal`); `false` (nothing written)
     * when it cannot.
     */
    restore(kernel: unknown, target: unknown): boolean;
    /**
     * The kernel, which stood at the restore point `from`, now stands at
     * `to` (a state re-recorded after a pass that changed only the model's
     * records): the point moves there, so a restore to `to` reads the
     * journal and the other points are kept.
     */
    rebase?(kernel: unknown, from: unknown, to: unknown): void;
}

/**
 * Under vitest, every replayed step is checked against the state the
 * snapshot would have loaded; a mismatch fails the test
 * (`tests/test-setup/checkpointShadow.ts`).
 */
const CHECK_REPLAY: boolean = KERNEL_SELF_CHECKS;

/**
 * A step that holds the states either side of it and restores one or the
 * other: a {@link SnapshotCommand}, or a {@link StateChangeCommand} (the
 * Offset gesture's, and every verb's built from two states).
 */
function holdsStates(command: Command): command is SnapshotCommand | StateChangeCommand {
    return command instanceof SnapshotCommand || command instanceof StateChangeCommand;
}

/**
 * Per mesh: its journal reader, the token the last step left it at, and
 * the insertion serial when the reader was last read (at that token).
 */
const marks = new WeakMap<object, { reader: JournalReader; token: unknown; serial: number }>();

/**
 * After a step, read the journal of the mesh it edited: a
 * state-holding step ({@link holdsStates}) leaves its mesh at the token it holds for that
 * end (its after-state, or its before-state after an undo); any other
 * command leaves it at no token the stacks hold.
 * @internal
 */
export function markStep(side: MeshSide, command: Command, action: 'execute' | 'undo'): void {
    const snapshot = holdsStates(command);
    const mesh = snapshot ? command.snapshotKernel : command.validationTarget;
    const journal = side.journal(mesh);
    if (!journal) return;
    let mark = marks.get(mesh as object);
    if (!mark) {
        mark = { reader: journal.listen(), token: null, serial: 0 };
        marks.set(mesh as object, mark);
    }
    const read = mark.reader.read();
    const since = mark.serial;
    mark.serial = side.serial();
    const token = !snapshot ? null : action === 'undo' ? command.peekBeforeState() : command.peekAfterState();
    if (token !== null && token === mark.token) {
        // The step's token is the checkpoint the journal built ({@link
        // checkpoint}); a write since means the mesh has left it.
        if (read.untracked || read.entities.length > 0) mark.token = null;
        return;
    }
    if (CHECK_REPLAY && mark.token !== null && token !== null && !read.untracked) {
        checkCheckpoint(side, mesh, mark.token, read.entities, since, token, command.name ?? 'command', action);
    }
    mark.token = token;
}

/**
 * Plan 070 slice 8 — the kernel's checkpoint built from the change
 * journal: the last step's token with the records of every entity written
 * since serialized again, every other record shared with it. `undefined`
 * when the journal cannot say (no step yet, the mesh left a token it
 * could not follow, or it read untracked): the caller takes `toJSON`.
 * Under vitest each one is compared with `toJSON`.
 * @internal
 */
export function checkpoint(side: MeshSide, kernel: IGeometryKernel): unknown {
    const mark = marks.get(kernel);
    if (!mark || mark.token === null) return undefined;
    const read = mark.reader.read();
    const since = mark.serial;
    mark.serial = side.serial();
    // Built even when the journal saw no write: what it does not see (a
    // curve re-fitted in place, a derivation record) is checked in the build.
    const built = read.untracked ? null : side.checkpoint(kernel, mark.token, read.entities, since);
    if (built === null) {
        mark.token = null;
        return undefined;
    }
    // The class's `toJSON`, as the replay's check (a spy counts the kernel's own).
    if (CHECK_REPLAY) {
        const full = Object.getPrototypeOf(kernel).toJSON.call(kernel);
        if (!jsonEqual(built, full)) {
            report({
                shadow: 'journal-checkpoint', command: 'checkpoint', action: 'execute', direction: 'forward',
                message: firstDifference(built, full),
            });
        }
    }
    mark.token = built;
    return built;
}

/**
 * After the caller took `token` whole (`toJSON`) because {@link checkpoint}
 * could not build one: the mesh stands at it now, so the next checkpoint
 * can be built from it. A mesh's first command then serializes it once,
 * for its before-state, not twice.
 * @internal
 */
export function adoptCheckpoint(side: MeshSide, kernel: IGeometryKernel, token: unknown): void {
    const journal = side.journal(kernel);
    if (!journal) return;
    let mark = marks.get(kernel);
    if (!mark) {
        mark = { reader: journal.listen(), token: null, serial: 0 };
        marks.set(kernel, mark);
    }
    mark.reader.read();
    mark.serial = side.serial();
    mark.token = token;
    side.adopted?.(kernel, token);
}

/**
 * Whether `kernel` has a checkpoint to build the next one from (its
 * journal reader open and a token adopted).
 * @internal
 */
export function hasCheckpoint(kernel: IGeometryKernel): boolean {
    return (marks.get(kernel)?.token ?? null) !== null;
}

/**
 * Plan 070 slice 8, as a shadow: the checkpoint the journal builds from
 * the last step's token must be the token this step took.
 */
function checkCheckpoint(
    side: MeshSide, mesh: unknown, prev: unknown, written: readonly unknown[], since: number, token: unknown,
    name: string, action: 'execute' | 'undo',
): void {
    let message: string | null;
    try {
        const built = side.checkpoint(mesh, prev, written, since);
        message = built === null || jsonEqual(built, token) ? null : firstDifference(built, token);
    } catch (e) {
        message = e instanceof Error ? e.message : String(e);
    }
    if (message !== null) {
        report({
            shadow: 'journal-checkpoint', command: name, action,
            direction: action === 'undo' ? 'inverse' : 'forward', message,
        });
    }
}

/** Where two mesh JSON values first differ, for the report. */
function firstDifference(built: unknown, token: unknown): string {
    const a = built as Record<string, unknown>;
    const b = token as Record<string, unknown>;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const x = a[key];
        const y = b[key];
        if (jsonEqual(x, y)) continue;
        if (Array.isArray(x) && Array.isArray(y)) {
            for (let i = 0; i < Math.max(x.length, y.length); i++) {
                if (!jsonEqual(x[i], y[i])) {
                    return `${key}[${i}] differs: built ${JSON.stringify(x[i])}, toJSON ${JSON.stringify(y[i])}`.slice(0, 600);
                }
            }
        }
        return `${key} differs`;
    }
    return 'differs';
}

/**
 * Whether `mesh` stands exactly at `token`: the last step left it there,
 * and its journal has recorded no write since.
 * @internal
 */
export function standsAt(mesh: IGeometryKernel, token: unknown): boolean {
    const mark = marks.get(mesh);
    if (!mark || mark.token === null || mark.token !== token) return false;
    const read = mark.reader.read();
    if (read.untracked || read.entities.length > 0) {
        mark.token = null;
        return false;
    }
    return true;
}

/**
 * Before an undo or redo: let a snapshot step write its gesture into its
 * mesh when the mesh stands at the state the step starts from.
 * @internal
 */
export function offerReplay(
    side: MeshSide, command: Command, restore: (kernel: IGeometryKernel, target: unknown) => void,
): void {
    if (!holdsStates(command)) return;
    const mesh = command.snapshotKernel;
    command.setReplay((from, delta, direction, target) => standsAt(mesh, from)
        ? replayStep(side, mesh, from, delta(), direction, command.name, restore, target)
        : undefined);
}

/**
 * Put `kernel`, which stands exactly at `from`, at the state `delta`
 * takes `from` to, and return that state's JSON: the gesture's records
 * written into the kernel when it takes them, else `restore` (the load).
 *
 * `known`, when the step holds it, is that state already (the other end
 * of an unsettled step): it is not built again from the delta, which
 * would copy every collection the delta touches.
 * @internal
 */
export function replayStep(
    side: MeshSide,
    kernel: IGeometryKernel,
    from: unknown,
    delta: MeshDelta,
    direction: 'forward' | 'inverse',
    name: string,
    restore: (kernel: IGeometryKernel, target: unknown) => void,
    known?: unknown,
): unknown {
    let target: unknown = known;
    if (target === undefined) try {
        target = applyMeshDelta(from, delta, direction);
    } catch (e) {
        if (!(e instanceof MeshDeltaMismatch)) throw e;
        // Not the state the delta was taken from: load what the snapshot
        // path makes of it (which throws under vitest).
        target = replayDelta(from, delta, direction, name);
        restore(kernel, target);
        return target;
    }
    const touched = touchedRecords(delta, direction, target as Record<string, unknown>);
    const some = Object.keys(touched).length > 0;
    if (!some && jsonEqual(from, target)) return target;
    if (!some || !replayInPlace(side, kernel, target, touched, name, direction)) restore(kernel, target);
    return target;
}

/** The write itself, under its perf mark; `false` leaves the load to the caller. */
function replayInPlace(
    side: MeshSide,
    kernel: IGeometryKernel,
    target: unknown,
    touched: Record<string, TouchedRecords>,
    name: string,
    direction: 'forward' | 'inverse',
): boolean {
    const action = direction === 'forward' ? 'redo' : 'undo';
    let replayed: boolean;
    try {
        replayed = perfMark('command.replay', () => side.into(kernel, target, touched));
    } catch (e) {
        if (CHECK_REPLAY) report({ shadow: 'in-place-replay', command: name, action, direction, message: e instanceof Error ? e.message : String(e) });
        return false;
    }
    if (!replayed) return false;
    // The class's `toJSON`, not the instance's: the check is the tests',
    // and the counts they pin of the kernel's own serializations (a spy
    // on the instance) stay as they are.
    if (CHECK_REPLAY && !jsonEqual(Object.getPrototypeOf(kernel).toJSON.call(kernel), target)) {
        report({ shadow: 'in-place-replay', command: name, action, direction, message: /* internal */ 'the mesh replayed in place differs from the snapshot' });
        return false;
    }
    return true;
}

/**
 * The records `delta` sets and removes going `direction`, read off the
 * delta and, for a record it changes in place, off `target` (the state
 * after it).
 * @internal
 */
export function touchedRecords(
    delta: MeshDelta,
    direction: 'forward' | 'inverse',
    target: Record<string, unknown>,
): Record<string, TouchedRecords> {
    const out: Record<string, TouchedRecords> = {};
    for (const [key, d] of Object.entries(delta.collections)) {
        const t: TouchedRecords = {
            set: new Map(), removed: new Set(), reorder: !!(direction === 'forward' ? d.order : d.baseOrder),
        };
        let byId: Map<string, EntityRecord> | null = null;
        for (const c of d.changes) {
            if (c.inner) {
                const records = target[key] as EntityRecord[];
                // Where the diff found it, when this delta came from one
                // and `target` is that end; else by id.
                const at = innerChangeIndex(c, direction);
                const found = at === undefined ? undefined : records[at];
                const indexed = found?.id === c.id ? found : indexedRecord(records, c.id);
                const r = indexed !== null ? indexed : (byId ??= new Map(records.map((x) => [x.id, x]))).get(c.id);
                if (!r) throw new MeshDeltaMismatch(`${key} ${c.id} is not present`);
                t.set.set(c.id, r);
                continue;
            }
            const from = direction === 'forward' ? c.before : c.after;
            const to = direction === 'forward' ? c.after : c.before;
            if (to === undefined) t.removed.add(c.id);
            else {
                t.set.set(c.id, to);
                if (from === undefined) t.reorder = true;
            }
        }
        out[key] = t;
    }
    for (const key of [...Object.keys(delta.values), ...Object.keys(delta.objects ?? {})]) {
        out[key] ??= { set: new Map(), removed: new Set(), reorder: false };
    }
    return out;
}
