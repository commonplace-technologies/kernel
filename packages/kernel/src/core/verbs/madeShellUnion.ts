/**
 * The union of the closed shells one step built (`uniteMadeShells.ts`)
 * and the check that none of them overlap (`ShellOverlap.ts`), with the
 * exact Boolean engine they need, as one lazily loaded part: a sweep and
 * a revolve load it before they commit, and read it synchronously inside
 * their step.
 * @internal
 */
import { kernelPart } from '../kernelPart';

/** The loaded modules, or `null` before {@link loadMadeShellUnion} resolves. */
let ops: (typeof import('./uniteMadeShells') & typeof import('../half-edge/ShellOverlap')) | null = null;

/**
 * Load the union of a step's shells (once).
 * @internal
 */
export const loadMadeShellUnion = kernelPart('made-shell-union', () => Promise.all([
    import('./uniteMadeShells'),
    import('../half-edge/ShellOverlap'),
    import('../bsp/MeshBoolean').then((m) => m.loadExactBooleanEngine()),
]).then(([unite, overlap]) => { ops = { ...unite, ...overlap }; }));

/**
 * The loaded union and overlap check.
 * @internal
 */
export function madeShellUnion(): NonNullable<typeof ops> {
    if (!ops) throw new Error('The union of the shells a step made is still loading.');
    return ops;
}
