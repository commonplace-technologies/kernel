/**
 * The mesh undo steps: {@link SnapshotCommand} (state before and after a
 * closure), {@link StateChangeCommand} (states the caller already holds)
 * and the Offset gesture's {@link ExtrudeStateChangeCommand}, with the
 * checkpoint and in-place replay helpers they run on. They hold one kernel and nothing of the document, so
 * they belong to the kernel package (plan 132 step 3b); the history that
 * runs them, the command manager, stays in the app and re-exports them.
 * @internal
 */
import { withoutWorkLimits } from '../WorkLimits';
import type { Vector3 } from '../math/linear';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import type { IGeometryKernel } from '../IGeometryKernel';
import { perfMark } from '../diagnostics/PerfInstrumentation';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { MeshDelta } from './MeshDelta';
import { checkpointerFor, type CheckpointToken } from './KernelCheckpoint';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { kernelPart } from '../kernelPart';
import { differenceFromLoadOf } from '../half-edge/LoadEquivalence';
import { say, sentences } from '../messages/say';
import { meshRecordsToJSON, settleAsLoaded } from '../half-edge/HalfEdgeMeshIO';

/** Under vitest, a commit's first run is checked against a load of its after-state. */
const CHECK_FIRST_LOAD: boolean = KERNEL_SELF_CHECKS;
import type { Command } from './Command';
import { commandPasses } from './CommandPassLane';

/**
 * A delta that does not match the mesh it is replayed
 * on is a bug: some edit reached the mesh outside a command. Under vitest
 * it throws; in a shipped build it is reported and the delta is applied
 * anyway, which puts back every record the gesture touched.
 */
const STRICT_DELTA_REPLAY: boolean = KERNEL_SELF_CHECKS;

/** @internal */
export function replayDelta(state: unknown, delta: MeshDelta, direction: 'forward' | 'inverse', name: string): unknown {
    try {
        return commandPasses().applyMeshDelta(state, delta, direction);
    } catch (e) {
        if (STRICT_DELTA_REPLAY || !(e instanceof commandPasses().MeshDeltaMismatch)) throw e;
        console.warn(`${name}: ${e.message}; replaying without the check`);
        return commandPasses().applyMeshDelta(state, delta, direction, { verify: false });
    }
}

/** The in-place replay (`ReplayStep.ts`) and the mesh's side of it, once loaded. */
let replay: { step: typeof import('./ReplayStep'); side: import('./ReplayStep').MeshSide } | null = null;

/**
 * The in-place replay and the mesh's side of it, once {@link loadReplayStep}
 * has loaded them; `null` before.
 * @internal
 */
export function loadedReplay(): typeof replay {
    return replay;
}

/** The part behind {@link loadReplayStep}. */
const replayStepPart = kernelPart('replay-step', async () => {
    // `JournalRestore` registers the previews' journal restore (`RestoreInPlace.ts`).
    const [step, mesh, , restore] = await Promise.all([
        import('./ReplayStep'), import('../half-edge/MeshDeltaReplay'), import('../half-edge/JournalRestore'),
        import('../half-edge/RestoreInPlace'),
    ]);
    replay = { step, side: mesh.meshReplaySide };
    // A gesture's start and end snapshots, built from the journal like a
    // command's: they share every record the gesture did not write with
    // the checkpoint chain, so the step committed from them diffs and
    // restores only what changed.
    restore.registerSnapshotTaker((m) => buildCheckpoint(m) as ReturnType<HalfEdgeMesh['toJSON']>);
});

/**
 * Load (once) the in-place replay of undo and redo, started by the first
 * history. Until it has loaded, undo and redo restore a step's state
 * whole: the same result, slower on a large mesh. `loadKernel()` loads it
 * with every other part.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadReplayStep(): Promise<void> {
    return replayStepPart().then(() => undefined);
}

/**
 * A checkpoint of `kernel` through its {@link checkpointerFor checkpointer}
 * (today `toJSON()`), under the perf mark the snapshot always had; built
 * from the change journal when it can say what changed (plan 070 slice 8).
 */
function takeCheckpoint(kernel: IGeometryKernel): CheckpointToken {
    return perfMark('command.toJSON', () => buildCheckpoint(kernel));
}

/**
 * A mesh's state for a scene snapshot (scene graph snapshot command):
 * equal to its `toJSON()`, built from the change journal as a command's
 * checkpoint is, so it shares every record nothing wrote with the last
 * one and costs what changed.
 * @internal
 */
export function sceneMeshJSON(mesh: HalfEdgeMesh): unknown {
    return buildCheckpoint(mesh);
}

/** {@link takeCheckpoint} without its perf mark. */
function buildCheckpoint(kernel: IGeometryKernel): CheckpointToken {
    const built = replay?.step.checkpoint(replay.side, kernel);
    if (built !== undefined) return built;
    const token = checkpointerFor(kernel).checkpoint(kernel);
    replay?.step.adoptCheckpoint(replay.side, kernel, token);
    return token;
}

/**
 * Take `kernel`'s first checkpoint now, off the gesture path (at idle
 * after a document opens): it is a
 * whole save, about half a second at 48k faces, which the first command
 * otherwise pays as it commits. Twice, so the one after it, built from
 * the journal, has its record index too. Nothing when the kernel already
 * has a checkpoint, or before the replay module has loaded; returns
 * whether it took one. The checkpoint is the kernel's journal base, never
 * a command's state, so an edit made outside a command before the first
 * command is still read.
 * @internal
 */
export function primeCheckpoint(kernel: IGeometryKernel): boolean {
    if (!replay || replay.step.hasCheckpoint(kernel)) return false;
    takeCheckpoint(kernel);
    takeCheckpoint(kernel);
    return true;
}

/** The state `delta` takes `from` to, loaded whole into `kernel`; returns it. */
function restoreFromDelta(kernel: IGeometryKernel, from: unknown, delta: MeshDelta, direction: 'forward' | 'inverse', name: string): unknown {
    const target = replayDelta(from, delta, direction, name);
    restoreCheckpoint(kernel, target);
    return target;
}

/**
 * A step's in-place replay: from `from`, across the delta
 * (asked for only when the replay goes ahead);
 * returns the state reached, or `undefined` when the kernel does not stand
 * at `from` (nothing done).
 * @internal
 */
export type InPlaceReplay = (from: unknown, delta: () => MeshDelta, direction: 'forward' | 'inverse', target?: unknown) => unknown;

/**
 * The state at the other end of a step from `from`, when the step holds
 * both and `from` is one of them; `undefined` otherwise (settled, or a
 * state the step does not hold). The replay then need not build it from
 * the delta.
 */
function heldOtherEnd(from: unknown, before: unknown, after: unknown): unknown {
    if (before === null || after === null) return undefined;
    return from === before ? after : from === after ? before : undefined;
}

/**
 * Restore `kernel` to `token`, under its perf mark: from the journal when
 * a restore point at `token` lets it write back only what changed (a
 * gesture that marked its end state, as Offset does), else whole through
 * its checkpointer (today `fromJSON()`).
 * @internal
 */
export function restoreCheckpoint(kernel: IGeometryKernel, token: CheckpointToken): void {
    perfMark('command.fromJSON', () => {
        if (!replay?.side.restore(kernel, token)) checkpointerFor(kernel).restore(kernel, token);
    });
    standsAtNow(kernel, token);
}

/**
 * Run `restore`, which moves `kernel` off `standing` (the state it stands
 * at now) to another. A restore writes the mesh in place, so one that
 * throws part-way would leave it in neither state: here it is put back at
 * `standing` whole (`fromJSON`) before the error goes on, so an undo, a
 * redo or a first load either arrives or changes nothing (found by a host test).
 * `standing` is `null` only when no state is held, and then nothing can
 * be put back.
 */
function allOrNothing<T>(kernel: IGeometryKernel, standing: CheckpointToken | null, restore: () => T): T {
    try {
        return restore();
    } catch (e) {
        if (standing !== null) {
            try {
                // No limits in force: a stop must not stop the rollback it causes (`WorkLimits.ts`).
                withoutWorkLimits(() => {
                    checkpointerFor(kernel).restore(kernel, standing);
                    standsAtNow(kernel, standing);
                });
            } catch {
                // The state it stood at would not load either: the first error says why.
            }
        }
        throw e;
    }
}

/**
 * `state` (a checkpoint `kernel` stands at but for its records) with the
 * records the model keeps beside its entities read again (the carriers);
 * its entity arrays are kept, so a diff from the other end of the step
 * stays local. `null` for a kernel that is not a half-edge mesh. Only for
 * a pass that wrote no entity.
 */
function withRecordsOf(kernel: IGeometryKernel, state: CheckpointToken): CheckpointToken | null {
    if (!(kernel instanceof HalfEdgeMesh) || state === null || typeof state !== 'object') return null;
    const s = state as Record<string, unknown>;
    if (!Array.isArray(s.vertices) || !Array.isArray(s.halfEdges) || !Array.isArray(s.faces)) return null;
    // A state whose records name their edges' surfaces by place keeps its table (`curveGrids`, ABC 0007 00073794).
    const next = { vertices: s.vertices, halfEdges: s.halfEdges, faces: s.faces, ...meshRecordsToJSON(kernel), ...(Array.isArray(s.curveGrids) ? { curveGrids: s.curveGrids } : {}) } as CheckpointToken;
    replay?.side.rebase?.(kernel, state, next);
    standsAtNow(kernel, next);
    return next;
}

/**
 * Tell the replay that `kernel` stands exactly at `token`, which a restore
 * just put it at: the step that restored it, and the checkpoint built
 * next, start from there. (Without it, a token the journal built and the
 * mesh left before being put back would read as left.)
 */
function standsAtNow(kernel: IGeometryKernel, token: CheckpointToken): void {
    replay?.step.adoptCheckpoint(replay.side, kernel, token);
}

/**
 * Re-index the curved edges of a command's mesh whose shape changed with
 * their vertices where they were (`HalfEdgeMesh.syncCurvedEdgeIndex`).
 * Anything that is not a half-edge mesh is left alone.
 * @internal
 */
export function syncCurvedEdgeIndex(target: unknown): void {
    if (target instanceof HalfEdgeMesh) target.syncCurvedEdgeIndex();
}

/**
 * A command that captures the **entire** kernel state before and after an
 * operation, enabling undo by restoring the full snapshot.
 *
 * This is the simplest and most robust undo strategy: the `beforeState` is
 * captured at construction time via {@link IGeometryKernel.toJSON}, and the
 * `afterState` is captured after the first successful {@link execute} call.
 * Subsequent executions (redo) restore the `afterState` directly without
 * re-running the action.
 *
 * **Trade-off:** Full snapshots are memory-heavy for large models.
 *
 * @example
 * ```typescript
 * const cmd = new SnapshotCommand(mesh, () => {
 *   mesh.addEdge(vertexA, vertexB);
 * }, 'Draw Edge');
 * commandManager.execute(cmd);
 * ```
 *
 * @since 2025-Q4
 * @stability experimental
 * @experimental
 */
export class SnapshotCommand implements Command {
    private mesh: IGeometryKernel;
    private beforeState: unknown | null = null;
    private afterState: unknown | null = null;
    /**
     * The gesture's resolved layer: what it added,
     * removed or changed. Taken when the command first settles; from then
     * on it is the record, and the two states above are only kept while
     * the command is on top of a stack.
     */
    private delta: MeshDelta | null = null;
    /** The kernel's current JSON, when the command manager knows it. One use. */
    private currentStateHint: unknown | null = null;
    /** The next undo or redo's in-place replay (see {@link setReplay}). One use. */
    private replay: InPlaceReplay | null = null;
    private action: () => void;
    readonly name: string;

    /**
     * @param mesh - The geometry kernel whose state will be snapshotted.
     * @param action - The mutation callback to run on first execution.
     * @param name - Optional human-readable label (for debugging/logging).
     *
     * `beforeState` is captured lazily on first execute(),
     * NOT in the constructor. The command manager pre-fills it via
     * {@link setBeforeState} when the previous command's afterState is
     * known to equal the current state of THIS kernel, eliminating one of the
     * two full-mesh `toJSON()` calls per command. Callers must NOT
     * mutate the kernel between constructing a SnapshotCommand and
     * calling `execute()` — the audit confirmed every existing caller
     * does `new SnapshotCommand(...); cm.execute(cmd);` back-to-back,
     * so this is a safe change.
     */
    constructor(mesh: IGeometryKernel, action: () => void, name: string = 'Operation') {
        this.mesh = mesh;
        this.action = action;
        this.name = name;
    }

    /** The mutated kernel, for dev-build per-command validation. */
    get validationTarget(): unknown {
        return this.mesh;
    }

    /**
     * The kernel this command snapshots and restores. The command manager keys
     * its state cache on it: a cached state is only handed to a
     * command whose kernel is the one the state was taken from.
     */
    get snapshotKernel(): IGeometryKernel {
        return this.mesh;
    }

    /**
     * Pre-fill `beforeState` from the command manager's cache
     * before `execute()` runs. Throws if a real state is already set so
     * accidental double-prefill is caught. `state` must be the current
     * JSON of {@link snapshotKernel}; the command manager guarantees that by
     * keying its cache on the kernel.
     */
    setBeforeState(state: unknown): void {
        if (this.beforeState !== null) {
            throw new Error('SnapshotCommand.setBeforeState: beforeState already set');
        }
        this.beforeState = state;
    }

    /**
     * Take the before-state now, before the first `execute()`, when it was
     * not pre-filled: a pass that changes the kernel ahead of the action
     * (`MeshStep`'s parting of shared lines) leaves undo restoring the
     * kernel as it stood. A no-op once a state is held or the command ran.
     */
    captureBeforeState(): void {
        if (this.beforeState === null && this.afterState === null && this.delta === null) this.beforeState = takeCheckpoint(this.mesh);
    }

    /**
     * The kernel's current JSON, for the next replay of
     * a settled command (command manager's cache). `state` must be the
     * current JSON of {@link snapshotKernel}.
     */
    setCurrentStateHint(state: unknown): void {
        this.currentStateHint = state;
    }

    /**
     * How the next undo or redo may write its gesture into
     * the kernel rather than load a state whole: `replay` does so, and
     * returns the state reached, when the kernel stands at `from`
     * (command manager's journal says so), else `undefined`.
     */
    setReplay(replay: InPlaceReplay): void {
        this.replay = replay;
    }

    /**
     * Take the kernel from `from` across this command's delta, by the
     * replay when it may, and return the state reached; `undefined` when
     * it may not (nothing was done). The newest entry, which keeps both
     * states, takes its delta here and keeps it (it settles to it).
     */
    private replayFrom(from: unknown, direction: 'forward' | 'inverse'): unknown {
        const replay = this.replay;
        this.replay = null;
        if (!replay || from === null) return undefined;
        if (this.delta === null && (this.beforeState === null || this.afterState === null)) return undefined;
        return replay(from, () => this.resolvedDelta!, direction, heldOtherEnd(from, this.beforeState, this.afterState));
    }

    /**
     * Keep only the delta. Called by the command manager
     * once the command is no longer on top of a stack. Before the first
     * execute, or after one that threw, there is nothing to settle.
     */
    settle(): void {
        if (this.beforeState === null || this.afterState === null) return;
        this.delta ??= commandPasses().diffMeshJSON(this.beforeState, this.afterState);
        this.beforeState = null;
        this.afterState = null;
    }

    /** Whether the command holds its delta only (see {@link settle}). */
    get isSettled(): boolean {
        return this.delta !== null && this.beforeState === null;
    }

    /**
     * The gesture's resolved layer: the kept delta, or the diff of the two
     * states while the command keeps them; `null` before the first execute.
     */
    get resolvedDelta(): MeshDelta | null {
        if (this.delta !== null) return this.delta;
        if (this.beforeState === null || this.afterState === null) return null;
        // Kept: the gate reads it as the command commits, and the first
        // undo or redo, and the settle, would otherwise diff the states again.
        return this.delta = commandPasses().diffMeshJSON(this.beforeState, this.afterState);
    }

    /**
     * The before-state, given the after-state: the kept one, or the delta
     * replayed back from `after` (JSON only; the kernel is not touched).
     * `null` before the first execute.
     */
    beforeStateFrom(after: unknown): unknown | null {
        if (this.beforeState !== null) return this.beforeState;
        if (this.delta === null) return null;
        return replayDelta(after, this.delta, 'inverse', this.name);
    }

    /**
     * A command that has already run: `before` and `after` are its states,
     * and execute (redo) restores `after`. The command manager's coalescing
     * builds one over the ends of a run.
     */
    static fromStates(mesh: IGeometryKernel, before: unknown, after: unknown, name: string): SnapshotCommand {
        const command = new SnapshotCommand(mesh, () => {}, name);
        command.beforeState = before;
        command.afterState = after;
        return command;
    }

    private takeCurrentState(): unknown {
        const hint = this.currentStateHint;
        this.currentStateHint = null;
        return hint ?? takeCheckpoint(this.mesh);
    }

    /**
     * Read-only access to the captured before-state JSON. Returns null
     * if execute() hasn't run yet (and no pre-fill happened), and while
     * the command is settled. Used by the command manager to refresh its cache
     * after `undo()`.
     */
    peekBeforeState(): unknown | null {
        return this.beforeState;
    }

    /**
     * Read-only access to the captured after-state JSON. Returns null
     * if execute() hasn't run yet OR if action() threw. Used by
     * the command manager to refresh its cache after `execute()` / `redo()`.
     */
    peekAfterState(): unknown | null {
        return this.afterState;
    }

    /**
     * Re-record the after-state from the live kernel.
     *
     * Called only when the shell-orientation normalizer actually
     * flipped something, so the extra `toJSON` (the call an earlier change
     * worked to eliminate from the common path) is paid on the rare
     * inverted-shell gesture and never on an ordinary one. A no-op
     * before the first `execute()`, so a stray call cannot manufacture
     * an after-state that never existed.
     */
    refreshAfterState(): void {
        if (this.afterState === null) return;
        this.afterState = takeCheckpoint(this.mesh);
        this.delta = null;
    }

    /**
     * Read the model's records into the after-state again, its entities
     * kept (a pass after the command changed only the carriers); `false`
     * when it cannot, and the caller refreshes the whole state.
     */
    refreshRecords(): boolean {
        if (this.afterState === null) return false;
        const next = withRecordsOf(this.mesh, this.afterState);
        if (next === null) return false;
        this.afterState = next;
        this.delta = null;
        return true;
    }

    /**
     * On first call, captures `beforeState` if not pre-filled, runs the
     * action, and captures `afterState`. On subsequent calls (redo),
     * restores `afterState` directly. If the action throws, the kernel
     * is rolled back to `beforeState`.
     */
    execute() {
        // If we already have afterState (redo), restore it (written into
        // the kernel when it stands at the before-state).
        if (this.afterState !== null) {
            this.currentStateHint = null;
            const after = this.afterState;
            allOrNothing(this.mesh, this.beforeState, () => {
                if (this.replayFrom(this.beforeState, 'forward') === undefined) restoreCheckpoint(this.mesh, after);
            });
            return;
        }
        // A settled redo replays the delta forward.
        if (this.delta !== null) {
            const current = this.takeCurrentState();
            const delta = this.delta;
            const after = allOrNothing(this.mesh, current, () => this.replayFrom(current, 'forward')
                ?? restoreFromDelta(this.mesh, current, delta, 'forward', this.name));
            this.beforeState = current;
            this.afterState = after;
            return;
        }
        this.replay = null;

        // First run. Capture beforeState lazily if the command manager
        // didn't pre-fill it. This is the toJSON that an earlier change
        // eliminates in a command sequence — the cache hits and we
        // skip this call entirely on every command after the first.
        if (this.beforeState === null) {
            this.beforeState = takeCheckpoint(this.mesh);
        }
        try {
            this.action();
            this.afterState = takeCheckpoint(this.mesh);
        } catch (e) {
            // Rollback!
            restoreCheckpoint(this.mesh, this.beforeState);
            throw e; // Re-throw to the command manager
        }
    }

    /** Restores the kernel to the state captured before the action ran. */
    undo() {
        // A settled undo replays the delta backwards.
        if (this.beforeState === null && this.delta !== null) {
            const current = this.takeCurrentState();
            const delta = this.delta;
            const before = allOrNothing(this.mesh, current, () => this.replayFrom(current, 'inverse')
                ?? restoreFromDelta(this.mesh, current, delta, 'inverse', this.name));
            this.beforeState = before;
            this.afterState = current;
            return;
        }
        if (this.beforeState === null) {
            this.replay = null;
            throw new Error('SnapshotCommand.undo: beforeState not set (execute() never ran successfully)');
        }
        this.currentStateHint = null;
        // Written into the kernel when it stands at the after-state.
        const before = this.beforeState;
        allOrNothing(this.mesh, this.afterState, () => {
            if (this.replayFrom(this.afterState, 'inverse') === undefined) restoreCheckpoint(this.mesh, before);
        });
    }
}

/**
 * A command that restores pre-captured before/after state snapshots.
 *
 * Unlike {@link SnapshotCommand}, both snapshots are provided externally at
 * construction time. This is useful when the caller already has the two
 * states (e.g. from a drag operation that tracked its own before/after).
 * @internal
 */
export class StateChangeCommand implements Command {
    private mesh: IGeometryKernel;
    private beforeState: any;
    private afterState: any;
    /** The delta kept once settled (as on {@link SnapshotCommand}). */
    private delta: MeshDelta | null = null;
    /** The next undo or redo's in-place replay. One use. */
    private replay: InPlaceReplay | null = null;
    /** Whether the after-state has been loaded once (see {@link execute}). */
    private loaded = false;
    readonly name: string;

    /**
     * @param mesh - The geometry kernel to apply states to.
     * @param beforeState - Serialized state before the change (for undo).
     * @param afterState - Serialized state after the change (for execute/redo).
     * @param name - Optional human-readable label (for diagnostics).
     */
    constructor(mesh: IGeometryKernel, beforeState: any, afterState: any, name: string = 'StateChange') {
        this.mesh = mesh;
        this.beforeState = beforeState;
        this.afterState = afterState;
        this.name = name;
    }

    /**
     * The mutated kernel, for dev-build per-command
     * validation. Inherited by {@link ExtrudeStateChangeCommand}.
     */
    get validationTarget(): unknown {
        return this.mesh;
    }

    /**
     * The kernel this command restores (as on {@link SnapshotCommand}):
     * the in-place replay reads its journal.
     */
    get snapshotKernel(): IGeometryKernel {
        return this.mesh;
    }

    /** The next undo or redo's in-place replay (see {@link SnapshotCommand.setReplay}). */
    setReplay(replay: InPlaceReplay): void {
        this.replay = replay;
    }

    /**
     * Restores the `afterState` snapshot (apply / redo): written into the
     * kernel when it stands at the before-state, else loaded.
     *
     * The first run writes it through the journal (what changed since
     * the kernel's restore point) and then settles the mesh as a load of
     * it would (`HalfEdgeMeshIO.settleAsLoaded`: the index anew in the
     * mesh's order, the shared curve objects), loading it whole only when
     * a load might change or refuse it. Under vitest the result is
     * compared with a load (`LoadEquivalence.ts`).
     */
    execute() {
        if (!this.loaded) {
            // The after-state was built by the caller and never loaded.
            // Written through the journal (only what changed), then
            // settled as a load of it would leave the mesh; loaded whole
            // when only a load will do.
            // The kernel stands at the before-state the caller captured.
            allOrNothing(this.mesh, this.beforeState, () => {
                restoreCheckpoint(this.mesh, this.afterState);
                const mesh = this.mesh instanceof HalfEdgeMesh ? this.mesh : null;
                if (mesh && !settleAsLoaded(mesh)) {
                    checkpointerFor(mesh).restore(mesh, this.afterState);
                    standsAtNow(mesh, this.afterState);
                }
                if (mesh && CHECK_FIRST_LOAD) {
                    const diff = differenceFromLoadOf(mesh, this.afterState);
                    if (diff) throw new Error(`StateChangeCommand(${this.name}): the state written in place does not read as its load: ${diff}`);
                }
            });
            this.loaded = true;
            return;
        }
        if (this.afterState === null) {
            // Settled: the delta forward from the kernel as it stands.
            const current = takeCheckpoint(this.mesh);
            const after = allOrNothing(this.mesh, current, () => this.replayFrom(current, 'forward')
                ?? restoreFromDelta(this.mesh, current, this.delta!, 'forward', this.name));
            this.beforeState = current;
            this.afterState = after;
            return;
        }
        allOrNothing(this.mesh, this.beforeState, () => {
            if (this.replayFrom(this.beforeState, 'forward') === undefined) restoreCheckpoint(this.mesh, this.afterState);
        });
    }

    /** Restores the `beforeState` snapshot (undo), as {@link execute} does the after-state. */
    undo() {
        if (this.beforeState === null) {
            const current = takeCheckpoint(this.mesh);
            const before = allOrNothing(this.mesh, current, () => this.replayFrom(current, 'inverse')
                ?? restoreFromDelta(this.mesh, current, this.delta!, 'inverse', this.name));
            this.beforeState = before;
            this.afterState = current;
            return;
        }
        allOrNothing(this.mesh, this.afterState, () => {
            if (this.replayFrom(this.afterState, 'inverse') === undefined) restoreCheckpoint(this.mesh, this.beforeState);
        });
    }

    /** As {@link SnapshotCommand}'s: the replay when it may, `undefined` (nothing done) when not. */
    private replayFrom(from: unknown, direction: 'forward' | 'inverse'): unknown {
        const replay = this.replay;
        this.replay = null;
        if (!replay || from === null) return undefined;
        if (this.delta === null && (this.beforeState === null || this.afterState === null)) return undefined;
        return replay(from, () => this.resolvedDelta!, direction, heldOtherEnd(from, this.beforeState, this.afterState));
    }

    /**
     * Keep only the delta once the command is under the
     * top of a stack (see {@link SnapshotCommand.settle}).
     */
    settle(): void {
        if (this.beforeState === null || this.afterState === null) return;
        this.delta ??= commandPasses().diffMeshJSON(this.beforeState, this.afterState);
        this.beforeState = null;
        this.afterState = null;
    }

    /** Whether the command holds its delta only. */
    get isSettled(): boolean {
        return this.delta !== null && this.beforeState === null;
    }

    /** The resolved layer (see {@link SnapshotCommand.resolvedDelta}). */
    get resolvedDelta(): MeshDelta | null {
        if (this.delta !== null) return this.delta;
        if (this.beforeState === null || this.afterState === null) return null;
        // Kept: the gate reads it as the command commits, and the first
        // undo or redo, and the settle, would otherwise diff the states again.
        return this.delta = commandPasses().diffMeshJSON(this.beforeState, this.afterState);
    }

    /**
     * Re-record the after-state from the live kernel (a pass after the
     * command ran changed it: the active tags, ADR-128 D4). A no-op once
     * settled.
     */
    rerecordAfterState(): void {
        if (this.afterState === null) return;
        const was = this.afterState;
        this.afterState = takeCheckpoint(this.mesh);
        // The mesh stands at it: the next undo and redo write back only what changed.
        replay?.side.rebase?.(this.mesh, was, this.afterState);
        standsAtNow(this.mesh, this.afterState);
        this.delta = null;
    }

    /**
     * Read the model's records into the after-state again, its entities
     * kept (the carrier pass, which writes no entity); `false` when it
     * cannot, and the caller re-records the whole state. Never for a pass
     * that wrote an entity (the active tags): its after-state must be
     * read whole ({@link rerecordAfterState}).
     */
    refreshRecords(): boolean {
        if (this.afterState === null) return false;
        const next = withRecordsOf(this.mesh, this.afterState);
        if (next === null) return false;
        this.afterState = next;
        this.delta = null;
        return true;
    }

    /**
     * Read-only access to the before-state snapshot (as on
     * {@link SnapshotCommand}): what an operation found, for a caller that
     * needs to know what it changed (ADR-108 D8's imprint on commit).
     * `null` while the command is settled; the newest command never is.
     */
    peekBeforeState(): unknown {
        return this.beforeState;
    }

    /** Read-only access to the after-state snapshot; `null` while settled. */
    peekAfterState(): unknown {
        return this.afterState;
    }
}

/**
 * ADR-021 Phase 1 — gesture metadata recorded at offset commit time
 * so a follow-up "Make Context from Region" action can recover the
 * source face's pre-offset loop, the gesture's signed depth, and
 * the operand's sign without having to re-derive any of it from the
 * post-commit mesh (which has already been mutated by extrudeFace and
 * — for inward gestures — the orientation-fix path).
 *
 * `loopPositions` are in the host's local frame, recorded BEFORE
 * `extrudeFace` deletes the source face. `normal` is the source
 * face's outward unit normal at gesture start. `distance` is the
 * signed scalar projected onto the normal — positive = outward,
 * negative = inward. `operandSign` is the sign of the host's active
 * Context (`'+1'` solid or `'-1'` void); v1 only enables promotion
 * on `+1` operands but the field is recorded unconditionally so a
 * future phase can lift the gate without re-versioning the metadata.
 *
 * ADR-021 Phase 2 (2026-05-10) — `loopEdgeCurves` carries per-edge
 * curve descriptors aligned with `loopPositions`: `loopEdgeCurves[i]`
 * is the curve of the half-edge from `loopPositions[i]` to
 * `loopPositions[(i + 1) % N]`. For straight edges the entry is the
 * canonical `{ type: 'line' }`. For arc-curved edges the entry
 * preserves the full ArcCurve parameterization so the promotion path
 * can reconstruct the curve without re-deriving from positions
 * (vertex positions alone don't disambiguate which arc the user drew
 * — radius, sweep direction, plane-normal, refAxis are all needed).
 *
 * Optional for back-compat: pre-Phase-2 callers / serialized commands
 * without `loopEdgeCurves` are interpreted as all-straight by the
 * extraction path, which matches the Phase 1 behavior exactly.
 * @internal
 */
export interface OffsetGestureMetadata {
    loopPositions: Vector3[];
    normal: Vector3;
    distance: number;
    operandSign: '+1' | '-1';
    loopEdgeCurves?: EdgeCurveJSON[];
}

/**
 * ADR-021 Phase 1 — offset commit command. Identical to
 * {@link StateChangeCommand} in behavior (the kernel's before/after
 * states already round-trip via JSON), distinguished only by the
 * gesture-metadata payload that lets the command manager
 * pick it out of the undo stack and the promote region hook extract the
 * swept region without round-tripping through the post-commit mesh.
 *
 * The before-state is exposed via {@link beforeOffsetState} so the
 * promotion path can revert the host's mesh to its pre-offset
 * topology without subclasses or visibility hacks. Subsequent
 * mutations on the host are unaffected — the snapshot is captured at
 * construction and never mutated.
 * @internal
 */
export class ExtrudeStateChangeCommand extends StateChangeCommand {
    readonly metadata: OffsetGestureMetadata;

    constructor(
        mesh: IGeometryKernel,
        beforeState: any,
        afterState: any,
        metadata: OffsetGestureMetadata,
        name: string = sentences(say('step.offset')),
    ) {
        super(mesh, beforeState, afterState, name);
        this.metadata = metadata;
    }

    /**
     * Pre-offset mesh JSON. Used by the promote region hook to revert
     * the host's geometry as part of the promotion's atomic scene graph
     * snapshot.
     */
    get beforeOffsetState(): any {
        // Read only off the newest command (`getLastOffsetCommand`), which
        // is never settled, so the state is there.
        return this.peekBeforeState();
    }
}
