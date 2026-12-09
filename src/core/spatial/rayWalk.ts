/**
 * The thick-ray walk of `SpatialIndex.raycast`: a DDA over the grid's
 * cells along the ray, visiting the (2r+1)³ neighborhood of the first
 * cell and then the new slab at each step, clipped to the occupied box
 * and cut to a probe budget.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { floorCells } from './raycastFloor';
import { RAY_DIRECTION_ZERO_SUBSTITUTE } from '../math/tolerances/other';
import type { RaycastBudget, RaycastStats } from './SpatialIndex';

/**
 * What the walk reads off the index: its cell size and occupied box, in cells.
 * @internal
 */
export interface RayGrid {
    readonly cellSize: number;
    readonly cellCount: number;
    readonly minCx: number; readonly minCy: number; readonly minCz: number;
    readonly maxCx: number; readonly maxCy: number; readonly maxCz: number;
}

/**
 * Walk `rayDirection` from `rayOrigin` over `[near, far]` with a radius of
 * `radius`, calling `visit` on each cell probed; returns the work done.
 * @internal
 */
export function walkRay(
    g: RayGrid, rayOrigin: Vector3, rayDirection: Vector3, near: number, far: number, radius: number,
    budget: RaycastBudget | undefined, visit: (x: number, y: number, z: number) => void,
): RaycastStats {
    const stats: RaycastStats = { steps: 0, cellProbes: 0, requestedCellRadius: 0, cellRadius: 0 };
    
    // Normalize direction
    const dir = rayDirection.clone().normalize();

    const dirX = dir.x === 0 ? RAY_DIRECTION_ZERO_SUBSTITUTE : dir.x;
    const dirY = dir.y === 0 ? RAY_DIRECTION_ZERO_SUBSTITUTE : dir.y;
    const dirZ = dir.z === 0 ? RAY_DIRECTION_ZERO_SUBSTITUTE : dir.z;

    const start = rayOrigin.clone().add(dir.clone().multiplyScalar(near));

    let cx = Math.floor(start.x / g.cellSize);
    let cy = Math.floor(start.y / g.cellSize);
    let cz = Math.floor(start.z / g.cellSize);

    const stepX = Math.sign(dirX);
    const stepY = Math.sign(dirY);
    const stepZ = Math.sign(dirZ);

    const tDeltaX = Math.abs(g.cellSize / dirX);
    const tDeltaY = Math.abs(g.cellSize / dirY);
    const tDeltaZ = Math.abs(g.cellSize / dirZ);

    let tMaxX = stepX > 0 ? ((cx + 1) * g.cellSize - start.x) / dirX : (cx * g.cellSize - start.x) / dirX;
    let tMaxY = stepY > 0 ? ((cy + 1) * g.cellSize - start.y) / dirY : (cy * g.cellSize - start.y) / dirY;
    let tMaxZ = stepZ > 0 ? ((cz + 1) * g.cellSize - start.z) / dirZ : (cz * g.cellSize - start.z) / dirZ;

    if (tMaxX < 0) tMaxX += tDeltaX;
    if (tMaxY < 0) tMaxY += tDeltaY;
    if (tMaxZ < 0) tMaxZ += tDeltaZ;

    // Radius in cells. `let`: a budget may reduce it once the clipped
    // walk length is known (below).
    const requestedCellRadius = Number.isFinite(radius) ? Math.max(0, Math.ceil(radius / g.cellSize)) : 0;
    let cellRadius = requestedCellRadius;
    stats.requestedCellRadius = requestedCellRadius;
    stats.cellRadius = cellRadius;

    // Clip [near, far] to the occupied-cell AABB expanded by the
    // search radius (slab test). An empty index, or a ray that misses
    // the box entirely, returns nothing without walking a single cell.
    if (g.cellCount === 0) return stats;
    const tFarCap = Math.min(far - near, 100_000);
    const clipFor = (r: number): { tEnter: number; tExit: number } | null => {
        const pad = (r + 1) * g.cellSize;
        const o = [start.x, start.y, start.z];
        const d = [dirX, dirY, dirZ];
        const lo = [g.minCx * g.cellSize - pad, g.minCy * g.cellSize - pad, g.minCz * g.cellSize - pad];
        const hi = [(g.maxCx + 1) * g.cellSize + pad, (g.maxCy + 1) * g.cellSize + pad, (g.maxCz + 1) * g.cellSize + pad];
        let tIn = 0;
        let tOut = tFarCap;
        for (let a = 0; a < 3; a++) {
            let t0 = (lo[a] - o[a]) / d[a];
            let t1 = (hi[a] - o[a]) / d[a];
            if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
            if (t0 > tIn) tIn = t0;
            if (t1 < tOut) tOut = t1;
            if (tIn > tOut) return null;
        }
        return { tEnter: tIn, tExit: tOut };
    };

    // ── Work budget ────────────────────────────────────────────────
    // Predicted probes(r) = the seed block + Σ over axes of
    // (steps along that axis) × (that axis's slab area), with the walk
    // length taken from the clip AT that radius (the pad grows with r)
    // and every extent clamped to the occupied box, because
    // `collectCell` is never called outside it. It is an upper bound
    // on the real walk and monotone in r, so a binary search finds the
    // largest radius that fits.
    if (budget && cellRadius > 0) {
        const ext = [
            g.maxCx - g.minCx + 1,
            g.maxCy - g.minCy + 1,
            g.maxCz - g.minCz + 1,
        ];
        const dAbs = [Math.abs(dirX), Math.abs(dirY), Math.abs(dirZ)];
        const predict = (r: number): number => {
            const c = clipFor(r);
            if (!c) return 0;
            const len = Math.max(0, c.tExit - c.tEnter);
            const w = ext.map(e => Math.min(2 * r + 1, e));
            const stepsOn = dAbs.map(k => Math.ceil((len * k) / g.cellSize) + 1);
            return w[0] * w[1] * w[2]
                + stepsOn[0] * w[1] * w[2]
                + stepsOn[1] * w[0] * w[2]
                + stepsOn[2] * w[0] * w[1];
        };
        const floor = floorCells(cellRadius, budget, g.cellSize, predict);
        if (predict(cellRadius) > budget.maxCellProbes) {
            let lo = floor;            // always allowed
            let hi = cellRadius;       // known not to fit
            while (hi - lo > 1) {
                const mid = Math.floor((lo + hi) / 2);
                if (predict(mid) <= budget.maxCellProbes) lo = mid; else hi = mid;
            }
            cellRadius = lo;
            stats.cellRadius = cellRadius;
        }
    }

    const clip = clipFor(cellRadius);
    if (!clip) return stats;
    const { tEnter, tExit } = clip;
    if (tEnter > 0) {
        // Advance the start point to the box entry so the walk begins
        // where the geometry can be.
        start.addScaledVector(dir, tEnter);
        cx = Math.floor(start.x / g.cellSize);
        cy = Math.floor(start.y / g.cellSize);
        cz = Math.floor(start.z / g.cellSize);
        tMaxX = stepX > 0 ? ((cx + 1) * g.cellSize - start.x) / dirX : (cx * g.cellSize - start.x) / dirX;
        tMaxY = stepY > 0 ? ((cy + 1) * g.cellSize - start.y) / dirY : (cy * g.cellSize - start.y) / dirY;
        tMaxZ = stepZ > 0 ? ((cz + 1) * g.cellSize - start.z) / dirZ : (cz * g.cellSize - start.z) / dirZ;
        if (tMaxX < 0) tMaxX += tDeltaX;
        if (tMaxY < 0) tMaxY += tDeltaY;
        if (tMaxZ < 0) tMaxZ += tDeltaZ;
    }
    const clippedDist = Math.max(0, tExit - tEnter);

    // Occupied-box clamps for the neighborhood loops. A cell outside
    // the box is empty by construction, so skipping it changes no
    // result — it only stops a wide radius probing thin air (a flat
    // model's z-extent is one cell, not 2r+1).
    const loX = g.minCx, hiX = g.maxCx;
    const loY = g.minCy, hiY = g.maxCy;
    const loZ = g.minCz, hiZ = g.maxCz;

    const collectCell = (x: number, y: number, z: number) => {
        stats.cellProbes++;
        visit(x, y, z);
    };

    // One step moves the walk by exactly one cell along one axis, so
    // the new cells within `cellRadius` are the (2r+1)² slab at the
    // leading face of the neighborhood — not the full (2r+1)³ block
    // the previous implementation re-collected on every step.
    const collectSlab = (axis: 0 | 1 | 2, baseCx: number, baseCy: number, baseCz: number, sign: number) => {
        const r = cellRadius;
        const x0 = Math.max(baseCx - r, loX), x1 = Math.min(baseCx + r, hiX);
        const y0 = Math.max(baseCy - r, loY), y1 = Math.min(baseCy + r, hiY);
        const z0 = Math.max(baseCz - r, loZ), z1 = Math.min(baseCz + r, hiZ);
        if (axis === 0) {
            const x = baseCx + sign * r;
            if (x < loX || x > hiX) return stats;
            for (let y = y0; y <= y1; y++)
                for (let z = z0; z <= z1; z++) collectCell(x, y, z);
        } else if (axis === 1) {
            const y = baseCy + sign * r;
            if (y < loY || y > hiY) return stats;
            for (let x = x0; x <= x1; x++)
                for (let z = z0; z <= z1; z++) collectCell(x, y, z);
        } else {
            const z = baseCz + sign * r;
            if (z < loZ || z > hiZ) return stats;
            for (let x = x0; x <= x1; x++)
                for (let y = y0; y <= y1; y++) collectCell(x, y, z);
        }
    };

    const collect = (baseCx: number, baseCy: number, baseCz: number) => {
        // Seed block: the full neighborhood of the first cell.
        const x0 = Math.max(baseCx - cellRadius, loX), x1 = Math.min(baseCx + cellRadius, hiX);
        const y0 = Math.max(baseCy - cellRadius, loY), y1 = Math.min(baseCy + cellRadius, hiY);
        const z0 = Math.max(baseCz - cellRadius, loZ), z1 = Math.min(baseCz + cellRadius, hiZ);
        for (let x = x0; x <= x1; x++)
            for (let y = y0; y <= y1; y++)
                for (let z = z0; z <= z1; z++) collectCell(x, y, z);
    };

    collect(cx, cy, cz);

    let tCurrent = 0;
    let steps = 0;
    // Cap the effective ray length to defend against `far = Infinity`
    // callers (e.g. the ambient selection handler, HalfEdgeMesh.raycast).
    // Pre-fix the DDA loop's termination depended on `tCurrent < dist`
    // and `steps < MAX_STEPS`; with `dist = Infinity`, MAX_STEPS also
    // became Infinity and the loop iterated over millions of empty
    // cells before saturating Number precision. User-visible symptom:
    // 168ms per click in a single-cuboid scene; reproducible "freeze"
    // on empty-space deselect-clicks because pickPositiveInstance only
    // runs when `snap.type === 'none'`. ABSOLUTE_MAX_DIST is set
    // to 100K world units — far beyond any realistic scene and well
    // past where finite-far callers (the host's snapping, at 1000)
    // would hit. Bounded callers see the original behavior unchanged.
    const dist = clippedDist;
    // Increase max steps if radius is large?
    const MAX_STEPS = Math.ceil(dist / g.cellSize) * 3 + 100;

    while (tCurrent < dist && steps < MAX_STEPS) {
        steps++;
        stats.steps = steps;
        if (tMaxX < tMaxY) {
            if (tMaxX < tMaxZ) {
                tCurrent = tMaxX;
                tMaxX += tDeltaX;
                cx += stepX;
                collectSlab(0, cx, cy, cz, stepX);
            } else {
                tCurrent = tMaxZ;
                tMaxZ += tDeltaZ;
                cz += stepZ;
                collectSlab(2, cx, cy, cz, stepZ);
            }
        } else {
            if (tMaxY < tMaxZ) {
                tCurrent = tMaxY;
                tMaxY += tDeltaY;
                cy += stepY;
                collectSlab(1, cx, cy, cz, stepY);
            } else {
                tCurrent = tMaxZ;
                tMaxZ += tDeltaZ;
                cz += stepZ;
                collectSlab(2, cx, cy, cz, stepZ);
            }
        }
    }

    return stats;
    return stats;
}
