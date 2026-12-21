/**
 * One undo step for a verb whose kernel edits the mesh in place and
 * reports what it did (Merge, Flip / Propagate / Rationalize Grain): the
 * app has always wrapped these in a {@link StateChangeCommand} built from
 * the mesh's JSON before and after the edit.
 *
 * The edit runs first, so the verb can read what it made (a merged face's
 * developability, say) while those objects are still the live mesh's.
 * The mesh is then put back to its before-state and the command applies
 * the after-state through the command manager, so the W13 gate judges the
 * step against the true before-state, even on the first command a mesh
 * sees (its baseline is taken as the command starts).
 *
 * The two states are the undo history's checkpoints (`snapshotForRestore`),
 * built from the change journal once its replay has loaded: they share
 * every record the edit did not write, the mesh is put back by writing
 * those records only, and the command's first run writes the after-state
 * the same way (it was two whole `toJSON` and
 * two whole `fromJSON` per verb). Before the replay loads, they are
 * `toJSON` and `fromJSON`, as they were.
 * @internal
 */
import { StateChangeCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { restoreFromSnapshot, snapshotForRestore } from '../half-edge/RestoreInPlace';
import { settleSharedLines, splitSharedLines } from '../half-edge/SharedLines';
import { VerbOperandError } from './VerbCore';

/**
 * Run `edit` on `mesh` and commit it as one `StateChangeCommand` named
 * `name`. `edit` throws a {@link VerbOperandError} when it changed
 * nothing (the kernels leave the mesh alone then); any other throw puts
 * the mesh back before it propagates.
 * @internal
 */
export function stateChangeStep<T>(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    name: string,
    edit: () => T,
): { committed: boolean; value: T } {
    const before = snapshotForRestore(mesh);
    // A line two sheets share is edited as its two copies, welded again
    // after where they still are two wires (`SharedLines.ts`).
    const shared = splitSharedLines(mesh);
    let value: T;
    try {
        value = edit();
    } catch (e) {
        if (!(e instanceof VerbOperandError) || shared.length > 0) restoreFromSnapshot(mesh, before);
        throw e;
    }
    settleSharedLines(mesh, shared);
    const after = snapshotForRestore(mesh);
    restoreFromSnapshot(mesh, before);
    const committed = commandManager.execute(new StateChangeCommand(mesh, before, after, name));
    return { committed, value };
}
