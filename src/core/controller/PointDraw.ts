/**
 * The Point tool's commit, shared by the point tool and
 * the `plotPoints` verb (`core/verbs/pointVerb.ts`): one
 * {@link AddVerticesCommand} adding each point as a free point mark
 * (`addVertex(p, { point: true })`). Kept out of the verb's module so the
 * tool does not pull the verb's schema into its chunk.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { CommandExecutor } from '../commands/Command';
import { AddVerticesCommand } from '../commands/GranularCommands';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';

/**
 * Plot each of `points` (mesh-local) as a point mark, as one undo step.
 * Returns the command when it committed, else `null`.
 * @internal
 */
export function plotPointsStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    points: readonly Vector3[],
): AddVerticesCommand | null {
    const command = new AddVerticesCommand(mesh, points.map((p) => ({ position: p.clone(), point: true })));
    return commandManager.execute(command) ? command : null;
}
