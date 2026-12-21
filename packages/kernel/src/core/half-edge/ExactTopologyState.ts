/**
 * The ADR-083 exact-topology state as data, so a worker decides topology
 * the way the main thread does.
 *
 * The two calibration multipliers (`useExactTopology.ts`) are module state,
 * seeded at load from dev-only `localStorage` keys, and the weld is
 * `toleranceContext.linear`, which the host's tolerance auto-scale
 * re-derives per commit. A worker has its own copy of both modules, no
 * `localStorage` and no hook, so without this the live re-fit's Booleans
 * and validation would decide on different tolerances from the main thread
 * that composed the input. The main thread takes a snapshot per job; the worker applies it
 * before running the job.
 *
 * @see ADR-083
 * @internal
 */
import { toleranceContext } from '../ToleranceContext';
import {
    getLinearRel,
    getPlanarityRel,
    setLinearRel,
    setPlanarityRel,
} from './useExactTopology';

/**
 * The two multipliers, and the weld they produced.
 * @internal
 */
export interface ExactTopologyState {
    linearRel: number;
    planarityRel: number;
    /** `toleranceContext.linear` on the main thread (the auto-scaled weld). */
    linear: number;
    /** `toleranceContext.linearSet`: false means no model size yet, weld 1e-4. */
    linearSet?: boolean;
}

/**
 * The current state, to send with a job.
 * @internal
 */
export function exactTopologyState(): ExactTopologyState {
    return {
        linearRel: getLinearRel(),
        planarityRel: getPlanarityRel(),
        linear: toleranceContext.linear,
        linearSet: toleranceContext.linearSet,
    };
}

/**
 * Make this thread decide as `s` says. For a worker, before each job; the
 * setters ignore a non-finite or non-positive multiplier, and so does this
 * for the weld.
 * @internal
 */
export function applyExactTopologyState(s: ExactTopologyState): void {
    setLinearRel(s.linearRel);
    setPlanarityRel(s.planarityRel);
    if (s.linearSet === false) toleranceContext.resetLinear();
    else if (Number.isFinite(s.linear) && s.linear > 0) toleranceContext.update({ linearTolerance: s.linear });
}
