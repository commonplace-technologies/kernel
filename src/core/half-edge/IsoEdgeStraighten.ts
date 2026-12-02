/**
 * The rim straightening of a grid-kind face's loops in `(u, v)`, taken out
 * of `TrimmedPatch.ts` (at its file-size entry).
 * @internal
 */
import type { UvPoint } from '../math/RuledStripTrim';
import { TOLERANCES } from '../math/KernelTolerances';
import { ISO_EDGE_WANDER_REL } from '../math/tolerances/halfEdge';

/**
 * A ring point this close (in the unit domain) to a cell line is on it, and
 * a crossing this close to a ring point is that point. The compose
 * converter merges positions a micrometer apart, so a cut vertex the
 * Boolean left a hair off a cell line and the crossing beside it become
 * one sample; reading it back must put it on the line.
 * @internal
 */
export const GRID_UV_SNAP = 1000 * TOLERANCES.railSurfaceParam;
const SNAP = GRID_UV_SNAP;

/**
 * A loop's `(u, v)`, each edge that runs along one parameter line (its
 * samples' `u`, or `v`, the same within {@link SNAP} or `ISO_EDGE_WANDER_REL`
 * of its run) put exactly on it: on the domain side it lies along, else at
 * its first sample's value. Read back off the trim, such a rim wanders off
 * its line by rounding; earcut then takes three of its samples, a hair from
 * collinear in `(u, v)`, for a triangle, which in space spans the rim's bend
 * and folds the face over its neighbor. Exactly on the line the samples are
 * collinear, and `splitCoarseAtRingVertices` keeps every one on the boundary.
 * `starts[e]` is edge `e`'s first index into `uv`. `wanderRel` (default
 * `ISO_EDGE_WANDER_REL`) is the run fraction an edge may wander and still
 * be put on its line; 0 puts only an edge within {@link SNAP} of it there.
 * @internal
 */
export function straightenIsoEdges(uv: UvPoint[], starts: readonly number[], wanderRel: number = ISO_EDGE_WANDER_REL): UvPoint[] {
    const n = uv.length;
    starts.forEach((start, e) => {
        const end = e + 1 < starts.length ? starts[e + 1] : n;
        if (end - start < 2) return;
        const idx: number[] = [];
        for (let i = start; i <= end; i++) idx.push(i % n);
        for (const k of [0, 1] as const) {
            const vals = idx.map((i) => uv[i][k]);
            const run = Math.max(...idx.map((i) => uv[i][1 - k])) - Math.min(...idx.map((i) => uv[i][1 - k]));
            const lim = Math.max(SNAP, wanderRel * run);
            if (!(Math.max(...vals) - Math.min(...vals) <= lim) || !(run > SNAP)) continue;
            const at = [0, 1].find((x) => vals.every((y) => Math.abs(y - x) <= lim)) ?? vals[0];
            for (const i of idx) uv[i] = k === 0 ? [at, uv[i][1]] : [uv[i][0], at];
        }
    });
    return uv;
}

/**
 * A ring point a hair off a cell line its neighbor in the ring lies on,
 * put on that line (the ring, in place): within `ISO_EDGE_WANDER_REL` of
 * the finest cell, never under {@link GRID_UV_SNAP}. The face across
 * mints its own crossing of a rim with its own cell line; read back here
 * by projection, it lands a hair off this face's line beside this face's
 * crossing, and can land past it (NIST FTC 10 AP242: 1.1e-6 below
 * `v = 1/3` on a fillet's rim, after the crossing at 1/3). The ring then
 * doubles back past the line, the cell cannot be traced, and the
 * fallback's slivers leave the rim open. Only beside a point on the line:
 * snapping every point near a line puts a step into a curved rim.
 * @internal
 */
export function onNeighbourLine(uv: UvPoint[], uGrid: readonly number[], vGrid: readonly number[]): UvPoint[] {
    const near = neighbourLineReach(uGrid, vGrid);
    const n = uv.length;
    const before = uv.slice();
    for (let i = 0; i < n; i++) {
        for (const k of [0, 1] as const) {
            const lines = k === 0 ? uGrid : vGrid;
            for (const nb of [before[(i + n - 1) % n], before[(i + 1) % n]]) {
                const at = nb[k];
                if (at === uv[i][k] || !(Math.abs(at - uv[i][k]) <= near) || !lines.includes(at)) continue;
                uv[i] = k === 0 ? [at, uv[i][1]] : [uv[i][0], at];
                break;
            }
        }
    }
    return uv;
}

/**
 * How far {@link onNeighbourLine} reaches: `ISO_EDGE_WANDER_REL` of the
 * finest cell, never under {@link GRID_UV_SNAP}.
 * @internal
 */
export function neighbourLineReach(uGrid: readonly number[], vGrid: readonly number[]): number {
    const step = (lines: readonly number[]) => Math.min(1, ...lines.slice(1).map((x, i) => x - lines[i]));
    return Math.max(SNAP, ISO_EDGE_WANDER_REL * Math.min(step(uGrid), step(vGrid)));
}

/**
 * Which of a rim segment's ends `a`, `b` the cell-line crossing `c` is
 * once the ring is placed (`null`: neither): each coordinate within
 * {@link GRID_UV_SNAP}, or within `reach` with `c` on a line there
 * ({@link onNeighbourLine} puts the end on it, and `placeGridLoops` keeps
 * one of two points a snap apart). Minted beside it, the crossing is dropped
 * by this face and kept by the face across, and the rim T-junctions; so it
 * takes the sample's place, and beside an edge's end (a vertex) is not
 * minted.
 * @internal
 */
export function mergedSample(c: UvPoint, a: UvPoint, b: UvPoint, uGrid: readonly number[], vGrid: readonly number[], reach: number): 'p' | 'q' | null {
    const onto = (p: UvPoint) => ([0, 1] as const).every((k) => {
        const d = Math.abs(c[k] - p[k]);
        return d <= SNAP || (d <= reach && (k === 0 ? uGrid : vGrid).includes(c[k]));
    });
    return onto(a) ? 'p' : onto(b) ? 'q' : null;
}
