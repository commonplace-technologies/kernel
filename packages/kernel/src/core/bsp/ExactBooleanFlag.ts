/**
 * `exactBooleanFirst` — the ship gate for ADR-118's exact classify-and-select
 * Boolean in front of the BSP engine.
 *
 * **Default ON** (decision, 2026-10-19, once slice 7 took the engine
 * off the main thread). With the gate off, Solidify and the Bake tools
 * (Bake Union, Bake Subtract, Intersect) stay on the BSP path: they pass
 * `exactFirst: false`, which is the behavior before slice 4, and do not
 * load the engine's chunk. With it on, a curved Boolean runs the exact
 * engine first, in a worker, and the BSP engine and its re-fit only when
 * it refuses; the result is committed when the answer is in
 * (host code; decision 2026-10-24, which reversed
 * slice 7's BSP-first commit for curved operands). The Bake tools run a
 * polyhedral pair the same way (decision 2026-11-14, after the BSP
 * soup's coplanar merge made an invalid face of Thingi10K 110356 that the
 * exact engine cut cleanly); Solidify's polyhedral groups still run the
 * BSP engine at once. A host's Solidify plan, called on its own, still
 * passes `exactFirst` as the gate says.
 *
 * The kernel's own entries are unchanged by the gate: `MeshBoolean` runs
 * the exact engine only when a caller passes `exactFirst: true`. The gate
 * is what those callers read to decide what to pass.
 *
 * Same shape as the retired `useExactTopology` flag (ADR-083): a
 * module-level boolean, a reader, a programmatic setter for tests, and a
 * developer setting (`cpt.exactBooleanFirst`, `'1'` on, `'0'` off)
 * resolved once at module load where the host honors developer settings
 * (the host: a dev server, or a shipped build with developer mode on;
 * never a test run or the demo; host code). Vitest
 * registers no host settings; suites call {@link setExactBooleanFirst}.
 *
 * @see ADR-118
 * @internal
 */

import { developerSetting } from '../hostEnvironment';

/** The compiled default: on since the engine runs in a worker (ADR-118 slice 7). */
const DEFAULT_ENABLED = true;

/**
 * The storage key a developer sets to live-test the exact engine.
 * @internal
 */
export const EXACT_BOOLEAN_FIRST_STORAGE_KEY = 'cpt.exactBooleanFirst';

let enabled = DEFAULT_ENABLED;

/**
 * Whether Solidify and the Bake tools run the exact Boolean engine first
 * (`BooleanOptions.exactFirst`): Solidify on curved operands, the Bake
 * tools on every pair.
 * @internal
 */
export function exactBooleanFirstEnabled(): boolean {
    return enabled;
}

/**
 * Set the gate (tests, debug console); `null` restores the compiled
 * default. Tests MUST restore it in `afterEach` / `finally`.
 * @internal
 */
export function setExactBooleanFirst(on: boolean | null): void {
    enabled = on ?? DEFAULT_ENABLED;
}

{
    const stored = developerSetting(EXACT_BOOLEAN_FIRST_STORAGE_KEY);
    if (stored === '1') enabled = true;
    else if (stored === '0') enabled = false;
}
