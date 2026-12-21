/**
 * The headless host (plan 132): a history for one mesh and the verb
 * context over it. Nothing in the app loads this file.
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { takeCarried } from '../half-edge/CreationTags';
import type { MeshVerbContext } from '../verbs/VerbCore';
import type { Command, CommandExecutor, CommandRefusal } from './Command';
import { syncCurvedEdgeIndex } from './MeshCommands';
import { commandPasses } from './CommandPassLane';
import { compareShadowCheckpoints } from './KernelCheckpoint';
import { carryMeshPostconditionStates, isMeshPostconditionQuiet, refreshMeshPostconditionBaseline, reportMeshPostconditionRefusal } from './MeshPostconditionGate';
import { beginMeshStep, finishMeshStep, gateMeshStep } from './MeshStep';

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
                command.undo();
                syncCurvedEdgeIndex(command.validationTarget);
                return false;
            }
            finishMeshStep(command, captures);
            const refusal = gateMeshStep(command, captures);
            if (refusal) {
                this.refusal = { kind: 'postcondition', refusal };
                try {
                    if (!refusal.confirmFresh) command.undo();
                    syncCurvedEdgeIndex(command.validationTarget);
                } finally {
                    // The gate's channel, after the rollback, as the app's history
                    // does; not for a dry run's scratch copy, whose refusal is its answer.
                    if (!isMeshPostconditionQuiet(command.validationTarget)) reportMeshPostconditionRefusal(refusal);
                }
                return false;
            }
        } catch (e) {
            // A command that threw part-way is put back, as far as it can be.
            try { command.undo(); } catch { /* nothing more to restore */ }
            this.refusal = { kind: 'threw', error: e instanceof Error ? e : new Error(String(e)) };
            return false;
        }
        this.undoStack.push(command);
        this.redoStack = [];
        this.settle();
        if (this.undoStack.length > this.maxStackSize) this.undoStack.shift();
        this.devChecks(command, 'execute');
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

    /** The earlier name of `lastStep`, kept until 0.2.0. @deprecated Use `lastStep`. */
    peekLastCommand(): Command | null {
        return this.lastStep();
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
        this.undoStack.push(merged);
        return merged;
    }

    /** Whether there is a step to undo. */
    canUndo(): boolean { return this.undoStack.length > 0; }
    /** Steps that can be undone. */
    undoCount(): number { return this.undoStack.length; }
    /** The earlier name of `undoCount`, kept until 0.2.0. @deprecated Use `undoCount`. */
    getUndoStackSize(): number { return this.undoCount(); }

    /** The names of the newest `count` undoable steps, oldest first. */
    recentSteps(count: number): string[] {
        return this.undoStack.slice(Math.max(0, this.undoStack.length - count)).map((c) => c.name ?? 'unknown');
    }
    /** The earlier name of `recentSteps`, kept until 0.2.0. @deprecated Use `recentSteps`. */
    getRecentHistory(count: number): string[] { return this.recentSteps(count); }
    /** Whether there is a step to redo. */
    canRedo(): boolean { return this.redoStack.length > 0; }

    /** Undo the newest step; `false` when there is none. */
    undo(): boolean {
        const command = this.undoStack.pop();
        if (!command) return false;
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
            getRoot: () => root, getDefinitionFromPath: () => root, getActiveCamera: () => undefined,
        },
        activePath: [],
    };
}
