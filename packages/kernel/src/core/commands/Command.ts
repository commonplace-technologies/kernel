/**
 * The kernel's unit of change: a {@link Command} applies an edit and can
 * reverse it, and a {@link CommandRefusal} says why one did not commit.
 *
 * These types live in the kernel package (ADR-132) because the mesh edit
 * step, its postcondition gate and the verbs are kernel code. The app's
 * undo stack runs them and re-exports both names.
 * @internal
 */
import type { TagSet } from '../tags/TagSet';
import type { VerbBecame } from '../verbs/VerbBecame';
import type { MeshEdit } from '../half-edge/MeshDocument';
import type { MeshPostconditionRefusal } from './MeshPostconditionGate';

/**
 * A reversible unit of work in the host.
 *
 * Every user-visible mutation (drawing an edge, moving a vertex, deleting
 * a face) is wrapped in a `Command` and executed via the command manager.
 * This enables undo/redo by calling {@link undo} to reverse the operation
 * and {@link execute} to re-apply it.
 *
 * Implementations include {@link SnapshotCommand} (full-state capture)
 * and {@link StateChangeCommand} (pre-captured before/after).
 *
 * @since 2025-Q4
 * @stability stable
 * @public
 */
export interface Command {
    /** Apply (or re-apply) the operation. */
    execute(): void;
    /** Reverse the operation, restoring the prior state. */
    undo(): void;
    /** Optional human-readable label (for diagnostics/logging). */
    readonly name?: string;
    /**
     * The geometry kernel this command mutates, exposed
     * so the dev-build per-command validation hook
     * ({@link file://./DevCommandValidation.ts DevCommandValidation})
     * can check mesh invariants synchronously at write time. Leave
     * `undefined` to opt out (commands that don't touch a single
     * `HalfEdgeMesh`: camera moves, scene-graph-wide snapshots).
     */
    readonly validationTarget?: unknown;
    /**
     * Re-capture this command's recorded after-state.
     *
     * The shell-orientation normalizer runs AFTER `execute()` has
     * already recorded its after-state, so a command that gets its
     * shell flipped must refresh that recording or redo would restore
     * the pre-flip (inverted) mesh. Commands that record nothing, or
     * that cannot re-record, simply omit this — the normalizer skips
     * any command that cannot refresh, which keeps a flip from ever
     * desyncing history.
     */
    refreshAfterState?(): void;
    /**
     * Re-capture the after-state of a command that recorded it before it
     * ran (`StateChangeCommand`), after a pass that only adds what the
     * model keeps beside the edit (the carriers, `CarrierSync.ts`). Such a
     * command does not run the other passes.
     */
    rerecordAfterState?(): void;
    /**
     * Read the model's records into the after-state again, keeping its
     * entities, after a pass that changed only those records (the
     * carriers); `false` when it cannot, and {@link refreshAfterState} is
     * called instead.
     */
    refreshRecords?(): boolean;
    /**
     * Drop whatever the command keeps only so its next
     * undo or redo is quick, keeping its delta. The command manager calls it once
     * the command is no longer on top of a stack. Optional.
     */
    settle?(): void;

    /**
     * ADR-022 (amended 2026-10-16) — true when the command changes no
     * Context's content: it only re-links one (a library Context's Detach
     * or Update). The edit guard (command manager)
     * lets such a command through where it refuses every other.
     */
    readonly leavesContentAlone?: boolean;

    /**
     * ADR-128 D4 — give what this command added outside a mesh (a guide)
     * the active `tags`, so its redo adds it tagged too. Returns how many
     * it tagged. A mesh's new entities are tagged by the command manager
     * itself (see the command manager). `carried` holds
     * the ids made as copies, which keep their own tags. Optional.
     */
    applyCreationTags?(tags: TagSet, carried: ReadonlySet<string>): number;
}

/**
 * Why the last the command manager did not commit: the W13
 * postcondition gate refused it, the edit guard refused it (a read-only
 * Context), or it threw. A headless caller (the core verb runner) reads
 * this to return a typed failure instead of a bare `false`.
 * @internal
 */
export type CommandRefusal =
    | {
        /** The step left the mesh broken, and was put back. */
        readonly kind: 'postcondition';
        /**
         * What the check found.
         * @internal
         */
        readonly refusal: MeshPostconditionRefusal;
    }
    | {
        /** The step would have edited a read-only Context. */
        readonly kind: 'read-only';
    }
    | {
        /** The step threw, and was put back as far as it could be. */
        readonly kind: 'threw';
        /** What it threw. */
        readonly error: Error;
    };

/**
 * What runs a kernel edit step: the part of a history the core verbs and
 * the commit imprint use (plan 132 step 3b). The app's command manager
 * implements it with undo, the gesture log and the edit guard; a headless
 * caller can implement it over one mesh. The kernel package defines it so
 * the verbs depend on no history of the app's.
 * @internal
 */
export interface CommandExecutor {
    /**
     * Run `command` as one step, through the postcondition gate. Returns
     * whether it committed; when it did not, the model is as it was and
     * {@link lastRefusal} says why.
     */
    execute(command: Command): boolean;
    /** Why the last {@link execute} did not commit; `null` after one that did. */
    lastRefusal(): CommandRefusal | null;
    /** The newest committed step, or `null`. */
    lastStep(): Command | null;
    /**
     * Fold the newest `count` steps into one named `name`, which undoes
     * and redoes them all; `null`, changing nothing, when there are fewer.
     */
    groupTop(count: number, name: string): Command | null;
    /**
     * Keep what became of the model's ids in `command`, a step a verb
     * just committed (`verbs/BecameSince.ts`). An executor that does not
     * chain them leaves it out.
     * @internal
     */
    noteBecame?(command: Command, became: VerbBecame): void;
    /**
     * Keep the edit a public verb made in `command`, the step it just
     * committed: its name and operands, for the save's record of edits.
     * @internal
     */
    noteEdit?(command: Command, edit: MeshEdit): void;
    /**
     * Take back `command`, the newest step, as though it had never run:
     * undo it and keep it on neither stack. A verb whose imprint cannot
     * land takes its own step back this way, so the edit and its imprint
     * land together or not at all. Returns `false`, changing nothing,
     * when `command` is not the newest step. An executor without it
     * leaves the step standing, with a notice that the imprint did not
     * run.
     * @internal
     */
    withdraw?(command: Command): boolean;
}

/**
 * The newest committed step of `executor`.
 * @internal
 */
export function lastStepOf(executor: CommandExecutor): Command | null {
    return executor.lastStep();
}
