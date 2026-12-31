/**
 * The headless host (plan 132): a history for one mesh and the verb
 * context over it. Nothing in the app loads this file.
 * @internal
 */
import { checkWorkNow, withoutWorkLimits } from '../WorkLimits';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { takeCarried } from '../half-edge/CreationTags';
import type { MeshVerbContext } from '../verbs/VerbCore';
import type { Command, CommandExecutor, CommandRefusal } from './Command';
import { syncCurvedEdgeIndex } from './MeshCommands';
import { commandPasses } from './CommandPassLane';
import { compareShadowCheckpoints } from './KernelCheckpoint';
import { carryMeshPostconditionStates, isMeshPostconditionQuiet, refreshMeshPostconditionBaseline, reportMeshPostconditionRefusal } from './MeshPostconditionGate';
import { beginMeshStep, finishMeshStep, gateMeshStep } from './MeshStep';
import type { VerbBecame } from '../verbs/VerbBecame';
import type { MeshEdit, MeshMerged } from '../half-edge/MeshDocument';
import { BecameChain } from '../verbs/BecameSince';

/**
 * What became of a model's ids since its base (`MeshHistory.becameSince`):
 * the lines, and whether a step they skip makes them incomplete.
 * @internal
 */
export interface BecameSinceBase {
    readonly became: VerbBecame;
    /**
     * A step since the base kept no `became` (a step no verb ran), or the
     * model was undone past its base: the lines are not the whole change.
     */
    readonly untracked: boolean;
}

/**
 * One model's record of what became of its ids since its base. A history
 * shared by several models keeps one for each: a step counts for the model
 * it changed (its `validationTarget`), and one that names none for every
 * model.
 */
interface SinceRecord {
    /** How many of the model's steps the undo stack held at the base. */
    baseDepth: number;
    /** The saved version the base stands for, when it stands for one. */
    baseVersion: string | null;
    /** How the base was made, when a merge made it: saved with every save read from it. */
    baseMerged: MeshMerged | null;
    /** The model's steps since the base that dropped off the undo stack, chained. */
    dropped: BecameChain;
    /** A dropped step kept no `became`. */
    droppedUntracked: boolean;
    /** The edits of the dropped steps, oldest first; `null` once one had none. */
    droppedEdits: MeshEdit[] | null;
}

function freshRecord(baseDepth: number): SinceRecord {
    return { baseDepth, baseVersion: null, baseMerged: null, dropped: new BecameChain(), droppedUntracked: false, droppedEdits: [] };
}

/** Whether `command` changed `model`: a step that names no model changed each. */
function touches(command: Command, model: unknown): boolean {
    const target = command.validationTarget;
    return target === undefined || target === model;
}

/**
 * A check that refuses a step as editing a read-only Context: the shape
 * of the app history's edit guard (command manager), so a dry
 * run of an app host refuses where its commit would.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshHistoryEditGuard {
    /** Called before the step runs; what it returns is handed to `check`. */
    before?(): unknown;
    /** Called after the step runs: a truthy answer refuses the step, which is put back. */
    check(command: Command, before: unknown): unknown;
}

/**
 * A history for one host that has no app: runs each step through the
 * same passes and the same gate as the app's command manager, and keeps
 * undo and redo. It has no edit guard, gesture log, creation tags or
 * listeners; a host that wants those wraps it.
 * @internal
 */
export class MeshHistory implements CommandExecutor {
    private undoStack: Command[] = [];
    private redoStack: Command[] = [];
    private refusal: CommandRefusal | null = null;
    /**
     * The redo steps the last {@link execute} that found any cleared, and
     * the undo depth it ran at: {@link withdraw} puts them back when it
     * takes that step back. Undo and redo forget it.
     */
    private cleared: { readonly depth: number; readonly redo: Command[] } | null = null;
    /** What became of the model's ids in each step a verb committed. */
    private readonly stepBecame = new WeakMap<Command, VerbBecame>();
    /** The public verbs' edits in each step, when a verb ran it. */
    private readonly stepEdits = new WeakMap<Command, readonly MeshEdit[]>();
    /** Each model's record since its base, by model (its mesh). */
    private readonly records = new Map<unknown, SinceRecord>();
    /** Steps kept for undo; the oldest is dropped past it (the app's command manager keeps 50). */
    readonly maxStackSize: number;

    /** A guard that refuses a step as read-only, as the command manager (a dry run borrows its host's: `DryRun.ts`). */
    readonly editGuard: MeshHistoryEditGuard | null;

    constructor(opts: { maxStackSize?: number; editGuard?: MeshHistoryEditGuard | null } = {}) {
        this.maxStackSize = Math.max(1, opts.maxStackSize ?? 50);
        this.editGuard = opts.editGuard ?? null;
    }

    /** Run a step and keep it for undo; `false`, with {@link lastRefusal} saying why, when it was refused and put back. */
    execute(command: Command): boolean {
        this.refusal = null;
        try {
            const captures = beginMeshStep(command);
            const guarded = this.editGuard && !command.leavesContentAlone ? this.editGuard : null;
            const guardBefore = guarded?.before?.();
            command.execute();
            if (guarded?.check(command, guardBefore)) {
                // Refused as the app's history refuses it, and put back; the
                // refusal is not reported (a dry run's answer is the report).
                this.refusal = { kind: 'read-only' };
                withoutWorkLimits(() => command.undo());
                syncCurvedEdgeIndex(command.validationTarget);
                return false;
            }
            finishMeshStep(command, captures);
            // A verb stopped while the step ran (or past its time limit by
            // the step's end) does not commit: the throw puts it back.
            checkWorkNow();
            const refusal = gateMeshStep(command, captures);
            if (refusal) {
                this.refusal = { kind: 'postcondition', refusal };
                try {
                    if (!refusal.confirmFresh) withoutWorkLimits(() => command.undo());
                    syncCurvedEdgeIndex(command.validationTarget);
                } finally {
                    // The gate's channel, after the rollback, as the app's history
                    // does; not for a dry run's scratch copy, whose refusal is its answer.
                    if (!isMeshPostconditionQuiet(command.validationTarget)) reportMeshPostconditionRefusal(refusal);
                }
                return false;
            }
            // The check after the step counts too: past the limit, nothing commits.
            checkWorkNow();
        } catch (e) {
            // A command that threw part-way is put back, as far as it can be.
            // Put back with no limits in force: a stop must not stop its own rollback.
            try { withoutWorkLimits(() => command.undo()); } catch { /* nothing more to restore */ }
            this.refusal = { kind: 'threw', error: e instanceof Error ? e : new Error(String(e)) };
            return false;
        }
        for (const [model, record] of this.records) {
            if (!touches(command, model)) continue;
            const depth = this.stepsOf(model).length;
            if (depth < record.baseDepth) {
                // Undone past the base and edited anew: the base can no longer be reached.
                record.baseDepth = depth;
                record.droppedUntracked = true;
                record.droppedEdits = null;
            }
        }
        if (this.redoStack.length > 0) this.cleared = { depth: this.undoStack.length, redo: this.redoStack };
        this.undoStack.push(command);
        this.redoStack = [];
        this.settle();
        if (this.undoStack.length > this.maxStackSize) this.dropOldest();
        this.devChecks(command, 'execute');
        return true;
    }

    /**
     * Take back `command`, the newest step, as though it had never run: it
     * is undone and kept on neither stack, and the redo steps its commit
     * cleared come back. `false`, changing nothing, when `command` is not
     * the newest step. A step the history dropped to stay within
     * {@link maxStackSize} when `command` ran is not restored.
     * @internal
     */
    withdraw(command: Command): boolean {
        if (this.lastStep() !== command) return false;
        // All or nothing (`MeshCommands.ts`): a throw leaves the model and the step where they were.
        // No limits in force: a verb stopped in its imprint takes its step back here.
        withoutWorkLimits(() => command.undo());
        this.undoStack.pop();
        const cleared = this.cleared;
        this.cleared = null;
        if (cleared && cleared.depth === this.undoStack.length && this.redoStack.length === 0) this.redoStack = cleared.redo;
        this.settle();
        this.reanchor(command, 'undo');
        return true;
    }

    /** Why the last {@link execute} refused its step, or `null` when it committed. */
    lastRefusal(): CommandRefusal | null {
        return this.refusal;
    }

    /** The newest committed step, or `null`. */
    lastStep(): Command | null {
        return this.undoStack[this.undoStack.length - 1] ?? null;
    }

    /** Join the newest `count` steps into one named step that undoes as one; `null` when there are fewer. */
    groupTop(count: number, name: string): Command | null {
        if (count < 1 || this.undoStack.length < count) return null;
        const run = this.undoStack.splice(this.undoStack.length - count, count);
        for (let i = 0; i < run.length - 1; i++) run[i].settle?.();
        const merged: Command = {
            name,
            validationTarget: run.map((c) => c.validationTarget).find((t) => t !== undefined),
            execute: () => { for (const c of run) c.execute(); },
            undo: () => { for (let i = run.length - 1; i >= 0; i--) run[i].undo(); },
            settle: () => { for (const c of run) c.settle?.(); },
        };
        carryMeshPostconditionStates(run, merged);
        const steps = run.map((c) => this.stepBecame.get(c));
        if (steps.some((b) => b !== undefined)) {
            const chain = new BecameChain();
            for (const b of steps) if (b) chain.add(b);
            this.stepBecame.set(merged, chain.read());
        }
        const edits = run.map((c) => this.stepEdits.get(c));
        if (edits.every((e) => e !== undefined)) this.stepEdits.set(merged, edits.flatMap((e) => e!));
        this.undoStack.push(merged);
        // A group that reaches below the base moves the base to its start.
        for (const [model, record] of this.records) {
            if (!touches(merged, model)) continue;
            const below = this.stepsOf(model).length - 1;
            if (record.baseDepth > below) record.baseDepth = below;
        }
        return merged;
    }

    /**
     * Keep what became of the model's ids in `command`, the step a verb just committed.
     * @internal
     */
    noteBecame(command: Command, became: VerbBecame): void {
        this.stepBecame.set(command, became);
    }

    /**
     * Keep the edit a public verb made in `command`, the step it just committed.
     * @internal
     */
    noteEdit(command: Command, edit: MeshEdit): void {
        this.stepEdits.set(command, [...(this.stepEdits.get(command) ?? []), edit]);
    }

    /**
     * The edits since the base ({@link becameSince}), oldest first, or
     * `null` when a step since was not a public verb's (or the record is
     * not whole, as `becameSince` says `untracked`).
     * @internal
     */
    editsSince(model: unknown): MeshEdit[] | null {
        const record = this.recordOf(model);
        const steps = this.stepsOf(model);
        if (record.droppedEdits === null || steps.length < record.baseDepth) return null;
        const out = [...record.droppedEdits];
        for (const command of steps.slice(record.baseDepth)) {
            const edits = this.stepEdits.get(command);
            if (!edits) return null;
            out.push(...edits);
        }
        return out;
    }

    /**
     * What became of the model's ids since its base: the model as it was
     * made or loaded, or at the last {@link markBecameBase}. The steps
     * undone are left out and the steps redone put back, so it always
     * describes the model as it stands.
     * @internal
     */
    becameSince(model: unknown): BecameSinceBase {
        const record = this.recordOf(model);
        const steps = this.stepsOf(model);
        const chain = new BecameChain(record.dropped);
        let untracked = record.droppedUntracked || steps.length < record.baseDepth;
        for (const command of steps.slice(record.baseDepth)) {
            const b = this.stepBecame.get(command);
            if (b) chain.add(b);
            else untracked = true;
        }
        return { became: chain.read(), untracked };
    }

    /**
     * The saved version {@link becameSince} reads from: the version the
     * model was copied from, or `null` when it stands for none.
     * @internal
     */
    sinceVersion(model: unknown): string | null {
        return this.recordOf(model).baseVersion;
    }

    /**
     * Read {@link becameSince} from `version`, a saved version the model,
     * as it stands, is `became` away from: a model loaded from a save
     * that said what became of its ids since the version it was copied
     * from (or from that version itself, `became` null).
     * @internal
     */
    continueSince(model: unknown, version: string, became: VerbBecame | null, edits: readonly MeshEdit[] | null = became ? null : []): void {
        this.markBecameBase(model);
        const record = this.recordOf(model);
        record.baseVersion = version;
        if (became) record.dropped.add(became);
        record.droppedEdits = edits ? [...edits] : null;
    }

    /**
     * The merge that made the model at its base (set after
     * {@link continueSince}), or `null`.
     * @internal
     */
    mergedAtBase(model: unknown): MeshMerged | null {
        return this.recordOf(model).baseMerged;
    }

    /** @internal */
    setMergedAtBase(model: unknown, merged: MeshMerged | null): void {
        this.recordOf(model).baseMerged = merged;
    }

    /**
     * Make the model as it stands the base {@link becameSince} reads from.
     * @internal
     */
    markBecameBase(model: unknown): void {
        this.records.set(model, freshRecord(this.stepsOf(model).length));
    }

    /** `model`'s record, begun at the model's first step in this history when it has none yet. */
    private recordOf(model: unknown): SinceRecord {
        let record = this.records.get(model);
        if (!record) {
            record = freshRecord(0);
            this.records.set(model, record);
        }
        return record;
    }

    /** The steps on the undo stack that changed `model`, oldest first. */
    private stepsOf(model: unknown): Command[] {
        return this.undoStack.filter((c) => touches(c, model));
    }

    /** Drop the oldest undo step; one since a model's base goes into that model's chain. */
    private dropOldest(): void {
        const oldest = this.undoStack.shift();
        if (!oldest) return;
        // The model it changed keeps it in its chain, read or not yet.
        if (oldest.validationTarget !== undefined) this.recordOf(oldest.validationTarget);
        for (const [model, record] of this.records) {
            if (!touches(oldest, model)) continue;
            if (record.baseDepth > 0) { record.baseDepth--; continue; }
            const b = this.stepBecame.get(oldest);
            if (b) record.dropped.add(b);
            else record.droppedUntracked = true;
            const edits = this.stepEdits.get(oldest);
            if (record.droppedEdits && edits) record.droppedEdits.push(...edits);
            else record.droppedEdits = null;
        }
    }

    /** Whether there is a step to undo. */
    canUndo(): boolean { return this.undoStack.length > 0; }
    /** Steps that can be undone. */
    undoCount(): number { return this.undoStack.length; }

    /** The names of the newest `count` undoable steps, oldest first. */
    recentSteps(count: number): string[] {
        return this.undoStack.slice(Math.max(0, this.undoStack.length - count)).map((c) => c.name ?? 'unknown');
    }
    /** Whether there is a step to redo. */
    canRedo(): boolean { return this.redoStack.length > 0; }

    /** Undo the newest step; `false` when there is none. */
    undo(): boolean {
        const command = this.undoStack.pop();
        if (!command) return false;
        this.cleared = null;
        try {
            command.undo();
        } catch (e) {
            // All or nothing (`MeshCommands.ts`): the model is where it was, and so is the step.
            this.undoStack.push(command);
            throw e;
        }
        this.redoStack.push(command);
        this.settle();
        this.reanchor(command, 'undo');
        return true;
    }

    /** Redo the step last undone; `false` when there is none. */
    redo(): boolean {
        const command = this.redoStack.pop();
        if (!command) return false;
        this.cleared = null;
        try {
            command.execute();
        } catch (e) {
            this.redoStack.push(command);
            throw e;
        }
        this.undoStack.push(command);
        this.settle();
        this.reanchor(command, 'redo');
        return true;
    }

    /**
     * As the command manager: every step under the top
     * of either stack keeps only its delta, so a long headless session does
     * not hold two whole-mesh snapshots per step. Each stack
     * moves by one entry per call, so settling the entry under each top is
     * enough.
     */
    private settle(): void {
        // The kernel's marks of split parts and copies (`CreationTags`) are
        // read by the app's history alone, to apply tags: a host with no
        // tags drops them each step, or they would gather for good.
        takeCarried();
        for (const stack of [this.undoStack, this.redoStack]) stack[stack.length - 2]?.settle?.();
    }

    /** Undo and redo restore accepted states: re-anchor the gate from them, never refuse. */
    private reanchor(command: Command, edge: 'undo' | 'redo'): void {
        refreshMeshPostconditionBaseline(command.validationTarget, command, edge);
        syncCurvedEdgeIndex(command.validationTarget);
        this.devChecks(command, edge);
    }

    /**
     * The app history's development checks, run at the same points: the
     * write-time validation (off unless enabled) and, under
     * vitest only, the shadow checkpoints (ADR-037 amendment). Neither
     * throws nor changes the mesh.
     */
    private devChecks(command: Command, action: 'execute' | 'undo' | 'redo'): void {
        if (isMeshPostconditionQuiet(command.validationTarget)) return;
        commandPasses().validateMeshAfterCommand(command, action);
        compareShadowCheckpoints(command, command.name ?? 'Operation', action);
    }
}

/**
 * The host {@link meshVerbContext} makes: a verb context whose history is a
 * {@link MeshHistory}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshHostContext = MeshVerbContext & {
    /** The history each verb's step runs through. */
    readonly commandManager: MeshHistory;
};

/**
 * A host for one mesh and no app (plan 132): the mesh is the document's
 * root, every path answers it, and steps run on a {@link MeshHistory},
 * which is returned so the caller can undo and redo.
 * @internal
 */
export function meshVerbContext(mesh: HalfEdgeMesh, history: MeshHistory = new MeshHistory()): MeshHostContext {
    const root = { geometry: mesh };
    return {
        commandManager: history,
        sceneGraph: {
            root: () => root, definitionAt: () => root, activeCamera: () => undefined,
        },
        activePath: [],
    };
}
