/**
 * Where Offset's sweep and drill come from (`railSweepLoader.ts`): the
 * one module a host build may swap to hold them out.
 *
 * The kernel always ships them. The host's demo build holds the BSP
 * out of its bundle, so its host code replaces this module with
 * a stand-in module, which has no `import()` of the BSP and
 * says the sweep is held. The kernel itself reads no build flag.
 * @internal
 */

/**
 * Whether this build holds the sweep and the drill out. Never in the
 * kernel; `true` in a host build that swaps this module.
 * @internal
 */
export const RAIL_SWEEP_HELD: boolean = false;

/**
 * Import the sweep and the drill.
 * @internal
 */
export function importRailSweep(): Promise<[typeof import('../bsp/TrimmedRailSweep'), typeof import('../bsp/TrimmedRailDrill')]> {
    return Promise.all([import('../bsp/TrimmedRailSweep'), import('../bsp/TrimmedRailDrill')]);
}
