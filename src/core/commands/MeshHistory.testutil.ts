/**
 * A {@link MeshHistory} for tests that want a refused step to fail the
 * test, as the app's command manager did with a throwing error callback:
 * `execute` throws the refusal instead of returning `false`.
 */
import type { Command } from './Command';
import { MeshHistory } from './MeshHistory';

/**
 * A history whose refused step throws.
 * @internal
 */
export class StrictMeshHistory extends MeshHistory {
    override execute(command: Command): boolean {
        if (super.execute(command)) return true;
        const refusal = this.lastRefusal();
        if (refusal?.kind === 'threw') throw refusal.error;
        throw new Error(`${command.name ?? 'command'} refused: ${JSON.stringify(refusal)}`);
    }
}
