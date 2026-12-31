/**
 * `useExactTopology` — the ADR-083 calibration multipliers.
 *
 * The rollout flag this module was named for was removed 2026-10-19
 * (ADR-083 Phase 2, ruling): the exact-topology path is the only
 * path. Weld and planarity tolerances are relative to the model's size and
 * near-plane verdicts use the exact predicate. What is left here is the two
 * runtime-tunable scale-relative multipliers the Developer panel dials.
 *
 * @see ADR-083
 * @internal
 */

import { LINEAR_REL, PLANARITY_REL } from '../math/ScaleRelativeTolerance';
import { developerSetting } from '../hostEnvironment';

// Resolved once at module load from the host's developer settings
// (`hostEnvironment.ts`; the host's code
// decides when they are honored). Vitest, a worker, Node: none; a worker
// is told the main thread's multipliers per job (`ExactTopologyState`).

// ---------------------------------------------------------------------------
// ADR-083 Phase 1 calibration knobs (tuned live in a host's dev panel).
// The two scale-relative multipliers are runtime-mutable so the weld/planarity
// feel can be dialed without editing code. Defaults come from
// ScaleRelativeTolerance; the Developer panel's keys seed them at load, where
// the host honors developer settings.
// ---------------------------------------------------------------------------

let linearRel = LINEAR_REL;
let planarityRel = PLANARITY_REL;
/** Writes the host made to a tolerance every model reads ({@link hostToleranceWrites}). */
let hostWrites = 0;

/**
 * Current weld auto-scale multiplier: `toleranceContext.linear = linearRel ×
 * context diagonal`.
 * @internal
 */
export function getLinearRel(): number {
    return linearRel;
}

/**
 * Current face-planarity band multiplier: `band = planarityRel × face extent`.
 * @internal
 */
export function getPlanarityRel(): number {
    return planarityRel;
}

/**
 * Set the weld auto-scale multiplier (dev panel / tests). Ignores non-finite
 * or non-positive values. Tests should restore the prior value.
 * @internal
 */
export function setLinearRel(v: number): void {
    if (Number.isFinite(v) && v > 0) { linearRel = v; hostWrites++; }
}

/**
 * Set the face-planarity band multiplier (dev panel / tests). Ignores
 * non-finite or non-positive values. Tests should restore the prior value.
 * @internal
 */
export function setPlanarityRel(v: number): void {
    if (Number.isFinite(v) && v > 0) { planarityRel = v; hostWrites++; }
}

/**
 * How many times the host has set a tolerance for every model: a ratio
 * here, or the weld on `toleranceContext` ({@link noteHostToleranceWrite}).
 * A model's own tolerances (`ModelTolerances.ts`) hold only until the next
 * such write, so a host that sets the weld for all its models still does.
 * @internal
 */
export function hostToleranceWrites(): number {
    return hostWrites;
}

/**
 * Count a write the host made to a tolerance every model reads.
 * @internal
 */
export function noteHostToleranceWrite(): void {
    hostWrites++;
}

/**
 * Put both multipliers in force without counting a host write: a model's
 * own tolerances going in force for one call, and back after it
 * (`ModelTolerances.ts`). The values were read from the setters, so they
 * are not checked again.
 * @internal
 */
export function putRels(linear: number, planarity: number): void {
    linearRel = linear;
    planarityRel = planarity;
}

// Seed of the two multipliers from the host's developer settings.
// Lets a reload keep the last-dialed calibration.
{
    const lr = Number(developerSetting('cpt.linearRel'));
    if (Number.isFinite(lr) && lr > 0) linearRel = lr;
    const pr = Number(developerSetting('cpt.planarityRel'));
    if (Number.isFinite(pr) && pr > 0) planarityRel = pr;
}
