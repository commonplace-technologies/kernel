/**
 * The cell radius a budgeted `SpatialIndex.raycast` may not cut below.
 */
import type { RaycastBudget } from './SpatialIndex';

/**
 * How many budgets' worth of probes a raycast may spend to keep its
 * `minRadius` floor on cells under a unit. A model sized by
 * `modelCellSize` never comes near it: its grid is at most 33 cells along
 * an axis there, about 7 budgets for a walk that covers the whole box.
 * @internal
 */
export const FLOOR_PROBE_CAP = 8;

/**
 * The floor, in cells, for a raycast of `cellRadius` cells: `minRadius` in
 * cells of `cellSize`. Under unit cells that is more cells than it was,
 * and a model sized to fine cells and then grown far past them (a part
 * read at 1/32 of its width, then a site drawn round it) would probe
 * millions of cells per query to honor it. There the floor gives way,
 * down to what it is at unit cells, to keep the walk under
 * {@link FLOOR_PROBE_CAP} budgets. At unit cells and over it is unchanged.
 * `predict(r)` is the raycast's upper bound on the probes at `r`,
 * monotone in `r`.
 * @internal
 */
export function floorCells(
    cellRadius: number,
    budget: RaycastBudget,
    cellSize: number,
    predict: (r: number) => number,
): number {
    const floor = Math.min(cellRadius, Math.max(0, Math.ceil(budget.minRadius / cellSize)));
    const unitFloor = Math.min(floor, Math.max(0, Math.ceil(budget.minRadius)));
    const cap = budget.maxCellProbes * FLOOR_PROBE_CAP;
    if (floor <= unitFloor || predict(floor) <= cap) return floor;
    let lo = unitFloor;
    let hi = floor;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (predict(mid) <= cap) lo = mid; else hi = mid;
    }
    return lo;
}
