/**
 * `useGroupedRebuild` — the ADR-007 Phase 4b rollout flag for building a
 * flat face of a composed soup in one step (`FlatRegionMerge.ts`) instead
 * of merging it back together a triangle at a time.
 *
 * Default ON since 2026-10-17 (after measurements of
 * the grouped rebuild). Same shape as the retired `useExactTopology` flag: a module-level boolean, a reader, a
 * setter for tests and benchmarks, and the `cpt.useGroupedRebuild`
 * developer setting (`'0'` turns it off, `'1'` on), honored where the
 * host honors developer settings (for example a dev server, or a shipped
 * build with developer mode on). A Node
 * script may set `CPT_GROUPED_REBUILD=0` or `1`.
 *
 * @see ADR-007
 * @internal
 */

import { developerSetting, hostEnvVar } from '../hostEnvironment';

let enabled = true;

/**
 * Whether a composed soup's flat faces are built in one step.
 * @internal
 */
export function groupedRebuildEnabled(): boolean {
    return enabled;
}

/**
 * Set the flag programmatically (tests, benchmarks, debug console). Tests
 * MUST restore the previous value in `afterEach`/`finally`.
 * @internal
 */
export function setUseGroupedRebuild(on: boolean): void {
    enabled = on;
}

{
    const envValue = hostEnvVar('CPT_GROUPED_REBUILD');
    if (envValue === '0') enabled = false;
    if (envValue === '1') enabled = true;
    const stored = developerSetting('cpt.useGroupedRebuild');
    if (stored !== null) enabled = stored !== '0';
}
