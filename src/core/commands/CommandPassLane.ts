/**
 * The edit lane's command passes (its first-paint rule, Tier 1): the
 * post-edit validation, the shell-orientation fix and the curve
 * reconciler the command manager runs after each edit. They are the lane's
 * app-side half (the kernel half is `half-edge/EditLane.ts`; ADR-037 keeps
 * the kernel from importing them), so this module registers itself as a
 * companion of the edit lane: `loadEditLane` loads both and
 * `editLaneLoaded` checks both.
 * @internal
 */
import { kernelPart } from '../kernelPart';
import { addEditLaneCompanion, editLane, EditLaneNotLoaded } from '../half-edge/EditLane';
import type * as CommandPassesModule from './CommandPasses';

/**
 * The command passes.
 * @internal
 */
export type CommandPassOps = typeof CommandPassesModule;

let ops: CommandPassOps | null = null;

/**
 * Make the command passes callable.
 * @internal
 */
export function registerCommandPasses(passes: CommandPassOps): void {
    ops = passes;
}

/**
 * The command passes; throws `EditLaneNotLoaded` before they have loaded.
 * @internal
 */
export function commandPasses(): CommandPassOps {
    if (ops === null) throw new EditLaneNotLoaded();
    return ops;
}

const loadCommandPasses = kernelPart('command-passes', 
    () => import('./CommandPasses').then((m) => { registerCommandPasses(m); }),
);

addEditLaneCompanion({ load: loadCommandPasses, loaded: () => ops !== null });

/**
 * Throw `EditLaneNotLoaded` unless the whole edit lane (kernel half and
 * command passes) has loaded: the command manager calls it before it
 * touches anything.
 * @internal
 */
export function requireEditLane(): void {
    editLane();
    commandPasses();
}
