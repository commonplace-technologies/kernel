/**
 * The spatial index as it was before ADR-122 P1: a `Map` of cells, each a
 * `Set` of item objects, and a reverse map of `{ key, item }` entries per
 * item. Kept verbatim (renamed) as the oracle for
 * `SpatialIndex.equivalence.test.ts`: the flat index must return the same
 * items, in the same order, for every query after every edit.
 */
import { Vector3 } from '../math/linear';
import { RAY_DIRECTION_ZERO_SUBSTITUTE } from '../math/tolerances/other';

/** @internal */
interface SpatialItem {
    id: string;
    position: Vector3;
    type: 'vertex' | 'edge' | 'face';
    start?: Vector3; // For edges
    end?: Vector3;   // For edges
}

/**
 * Optional work bound for a thick-ray query. See {@link SpatialIndex.raycast}.
 * @internal
 */
interface RaycastBudget {
    /**
     * Upper bound on grid-cell probes (one `Map` lookup each) for the query.
     * When the requested `radius` would exceed it, the radius is REDUCED —
     * never below `minRadius` — until the predicted probe count fits. The
     * prediction is an upper bound computed from the clipped ray length and
     * the occupied-cell box, so the bound holds for the actual walk.
     */
    maxCellProbes: number;
    /**
     * Radius (world units) the budget may not cut below. A caller migrating
     * from a fixed radius passes that radius here, so budgeting can only
     * ever WIDEN its query relative to before.
     */
    minRadius: number;
}

/**
 * Work done by the most recent {@link SpatialIndex.raycast}. Counts, not
 * clock: perf gates in this repo never use wall-clock (worker skew swamps a
 * 4×-vs-16× asymptotic margin), and a cell probe — string key + `Map.get` —
 * is the unit the thick-ray walk spends.
 * @internal
 */
interface RaycastStats {
    /** DDA steps taken. */
    steps: number;
    /** Grid-cell lookups performed (hits and misses alike). */
    cellProbes: number;
    /** Cell radius the caller asked for. */
    requestedCellRadius: number;
    /** Cell radius actually walked (smaller iff the budget truncated it). */
    cellRadius: number;
}

/**
 * A grid cell's key: one number while every coordinate is within
 * ±{@link CELL_KEY_RANGE} cells (17 bits each, inside a double's 53-bit
 * integer range), a `"cx,cy,cz"` string past that. The two forms never
 * collide in a `Map`, and each is one-to-one, so a cell has exactly one
 * key. A number hashes without building a string: rebuilding the index
 * was two thirds of `fromJSON`, most of it in these keys.
 */
type CellKey = number | string;

const CELL_KEY_RANGE = 65_536;
const CELL_KEY_SPAN = 2 * CELL_KEY_RANGE;

function cellKey(cx: number, cy: number, cz: number): CellKey {
    if (cx >= -CELL_KEY_RANGE && cx < CELL_KEY_RANGE
        && cy >= -CELL_KEY_RANGE && cy < CELL_KEY_RANGE
        && cz >= -CELL_KEY_RANGE && cz < CELL_KEY_RANGE) {
        return ((cx + CELL_KEY_RANGE) * CELL_KEY_SPAN + (cy + CELL_KEY_RANGE)) * CELL_KEY_SPAN + (cz + CELL_KEY_RANGE);
    }
    return `${cx},${cy},${cz}`;
}

/** @internal */
export class ReferenceSpatialIndex {
    private cellSize: number;
    private grid: Map<CellKey, Set<SpatialItem>> = new Map();
    // Which cells an item is in, with the object stored there: `remove`
    // deletes it from each cell directly instead of scanning the cell for
    // its id (a cell of a finely faceted wall holds hundreds of items).
    private itemToKeys: Map<string, { key: CellKey; item: SpatialItem }[]> = new Map();

    // Occupied-cell bounding box (cell coordinates, inclusive). Grown on
    // insert, never shrunk on remove (conservative), reset on clear() and
    // when the grid empties. `raycast` clips the ray to this box so a
    // query no longer walks 1000 units of empty cells past the model —
    // the pre-2026-09-14 hover cost at building scale (~80 ms/move at
    // 12k faces on a 12 m field was ALL empty-cell walking).
    private minCx = Infinity; private minCy = Infinity; private minCz = Infinity;
    private maxCx = -Infinity; private maxCy = -Infinity; private maxCz = -Infinity;

    /** Work counters for the most recent `raycast`. */
    lastRaycastStats: RaycastStats = { steps: 0, cellProbes: 0, requestedCellRadius: 0, cellRadius: 0 };

    /**
     * Hard upper bound on the number of cells a single edge may occupy.
     *
     * `insertEdge`'s DDA rasterizes every cell a segment crosses; a
     * vertex dragged to ~1e9 (cellSize ≈ 1) used to span ~1e9 cells —
     * each a `Map` insert — which froze the app for ~5s and ballooned
     * memory (the gizmo prompt makes such magnitudes trivially typeable, so
     * a single `mesh.spatialIndex.update` after a typed Move/Scale would
     * trigger it). Mirrors the `raycast` `ABSOLUTE_MAX_DIST = 100_000`
     * defense: an edge longer than this many cells falls back to BOUNDED
     * sampling (endpoint cells + evenly-spaced waypoints) instead of an
     * exhaustive walk, so the index stays correct-enough for queries
     * near the segment without unbounded work. 100K is far past any
     * realistic single edge (a 100K-unit edge at the default 1-unit
     * cell), so real geometry takes the exact DDA path unchanged.
     */
    private static readonly MAX_EDGE_CELLS = 100_000;

    /**
     * Number of evenly-spaced waypoint cells the bounded fallback samples
     * along an over-long edge (see `MAX_EDGE_CELLS`). Small and fixed so
     * the fallback is genuinely cheap; the exact cell set is approximated,
     * not reproduced, which is acceptable for an edge no user is picking
     * precisely.
     */
    private static readonly EDGE_FALLBACK_SAMPLES = 256;

    constructor(cellSize: number = 1.0) {
        this.cellSize = cellSize;
    }

    private insertAt(x: number, y: number, z: number, item: SpatialItem): void {
        this.insertToCell(
            Math.floor(x / this.cellSize), Math.floor(y / this.cellSize), Math.floor(z / this.cellSize), item,
        );
    }

    private growBounds(cx: number, cy: number, cz: number): void {
        if (cx < this.minCx) this.minCx = cx;
        if (cx > this.maxCx) this.maxCx = cx;
        if (cy < this.minCy) this.minCy = cy;
        if (cy > this.maxCy) this.maxCy = cy;
        if (cz < this.minCz) this.minCz = cz;
        if (cz > this.maxCz) this.maxCz = cz;
    }

    private insertToCell(cx: number, cy: number, cz: number, item: SpatialItem) {
        const key = cellKey(cx, cy, cz);
        let cell = this.grid.get(key);
        if (!cell) {
            cell = new Set();
            this.grid.set(key, cell);
            this.growBounds(cx, cy, cz);
        }
        // A curved edge is walked segment by segment, and consecutive
        // segments share a cell: register the item in a cell once.
        if (cell.has(item)) return;
        cell.add(item);

        let entries = this.itemToKeys.get(item.id);
        if (!entries) {
            entries = [];
            this.itemToKeys.set(item.id, entries);
        }
        entries.push({ key, item });
    }

    /**
     * Where a CURVED edge really runs, asked for by id whenever an edge
     * item is inserted. `path` is the polyline the item is rasterized
     * along in place of the straight `start → end` walk; `also` are extra
     * points whose cells the item is put in (an arc's center: its center
     * snap is asked for there, a whole radius from the arc). `null`, or no
     * resolver, keeps the straight walk.
     *
     * The owner of the edges installs it (`HalfEdgeMesh`), so every site
     * that inserts or updates an edge item is covered without each having
     * to know the curve. Without it a curved edge is indexed along its
     * chord: a query beside the curve, away from the chord's cells, does
     * not find it.
     */
    edgeShape: ((id: string) => { path: readonly Vector3[]; also?: readonly Vector3[] } | null) | null = null;

    /**
     * While `true`, `insert`, `remove` and `update` do nothing. A batch
     * build that makes and kills thousands of items (a Boolean result
     * rebuilt from its triangles) suspends the index and rebuilds it once
     * at the end (`HalfEdgeMesh.withSpatialIndexDeferred`); no query may
     * run while it is suspended.
     */
    suspended = false;

    /**
     * A rebuild owed since {@link deferRebuild}: run before the index is
     * next read, so a mesh nothing queries (a composite drawn once per
     * drag frame) never pays for one. Until then `insert`, `remove` and
     * `update` do nothing, as while {@link suspended}: the rebuild reads
     * the mesh as it is when it runs, which holds every edit made since.
     * A write must not run it: writes come from inside an edit (a
     * `killVertex` re-filing the edge it extends), where the faces being
     * relinked do not close, and the rebuild would walk each of them to
     * the step cap and index the partial loop.
     */
    private pendingRebuild: (() => void) | null = null;

    /** Empty the index now and fill it with `rebuild` when it is next used. */
    deferRebuild(rebuild: () => void): void {
        this.clear();
        this.pendingRebuild = rebuild;
    }

    /** Run the owed rebuild, if any. */
    private settle(): void {
        const rebuild = this.pendingRebuild;
        if (!rebuild) return;
        this.pendingRebuild = null;
        rebuild();
    }

    insert(item: SpatialItem) {
        if (this.suspended || this.pendingRebuild) return;
        if (item.type === 'edge' && (item as any).start && (item as any).end) {
            const shape = this.edgeShape ? this.edgeShape(item.id) : null;
            if (shape && shape.path.length >= 2) {
                for (let i = 0; i + 1 < shape.path.length; i++) {
                    this.insertEdge(item, shape.path[i], shape.path[i + 1]);
                }
                for (const p of shape.also ?? []) {
                    this.insertAt(p.x, p.y, p.z, item);
                }
            } else {
                this.insertEdge(item, (item as any).start, (item as any).end);
            }
        } else {
            // Default: Index by single position (Vertex/Face centroid)
            this.insertAt(item.position.x, item.position.y, item.position.z, item);
        }
    }

    // Rasterize 3D line segment into grid cells
    private insertEdge(item: SpatialItem, start: Vector3, end: Vector3) {
        // 3D Bresenham / DDA to find all cells intersected by segment
        const x = start.x;
        const y = start.y;
        const z = start.z;

        const cellX = Math.floor(x / this.cellSize);
        const cellY = Math.floor(y / this.cellSize);
        const cellZ = Math.floor(z / this.cellSize);

        const targetX = Math.floor(end.x / this.cellSize);
        const targetY = Math.floor(end.y / this.cellSize);
        const targetZ = Math.floor(end.z / this.cellSize);

        // Direction indicators
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const dz = end.z - start.z;

        const stepX = dx > 0 ? 1 : -1;
        const stepY = dy > 0 ? 1 : -1;
        const stepZ = dz > 0 ? 1 : -1;

        // tDelta: how far we move along the ray to cross a cell boundary in each dimension
        const tDeltaX = dx !== 0 ? Math.abs(this.cellSize / dx) : Infinity;
        const tDeltaY = dy !== 0 ? Math.abs(this.cellSize / dy) : Infinity;
        const tDeltaZ = dz !== 0 ? Math.abs(this.cellSize / dz) : Infinity;

        // tMax: how far we are along the ray to the *next* cell boundary
        // Initial distance to first boundary
        const DistX = stepX > 0 ? (cellX + 1) * this.cellSize - x : x - cellX * this.cellSize;
        const DistY = stepY > 0 ? (cellY + 1) * this.cellSize - y : y - cellY * this.cellSize;
        const DistZ = stepZ > 0 ? (cellZ + 1) * this.cellSize - z : z - cellZ * this.cellSize;

        let tMaxX = dx !== 0 ? Math.abs(DistX / dx) : Infinity;
        let tMaxY = dy !== 0 ? Math.abs(DistY / dy) : Infinity;
        let tMaxZ = dz !== 0 ? Math.abs(DistZ / dz) : Infinity;

        let cx = cellX;
        let cy = cellY;
        let cz = cellZ;

        // Insert initial cell
        this.insertToCell(cx, cy, cz, item);

        // The Manhattan cell span the exact DDA would walk. For a sane
        // edge this is small; a vertex typed/dragged to a huge magnitude
        // (the gizmo prompt makes ~1e9 trivially reachable) makes it
        // ~1e9 — an exhaustive rasterization that hard-freezes the app.
        const fullSpan = Math.abs(targetX - cellX)
            + Math.abs(targetY - cellY)
            + Math.abs(targetZ - cellZ);

        if (fullSpan > ReferenceSpatialIndex.MAX_EDGE_CELLS) {
            // Bounded fallback: don't rasterize every cell. Index the two
            // endpoint cells plus a bounded set of evenly-spaced waypoint
            // cells sampled ALONG the true segment, so spatial queries
            // near the line / either end still find this edge while the
            // work stays strictly O(EDGE_FALLBACK_SAMPLES). This is
            // intentionally approximate — an absurdly long edge is never
            // the geometry a user is precisely picking; the guard exists
            // to keep the index responsive, and the gizmo rejects such
            // magnitudes up-front (defense in depth). Consecutive samples
            // that land in the same cell are de-duplicated so we never
            // double-register a key for one item.
            let lastX = cx, lastY = cy, lastZ = cz;
            for (let i = 1; i <= ReferenceSpatialIndex.EDGE_FALLBACK_SAMPLES; i++) {
                const t = i / ReferenceSpatialIndex.EDGE_FALLBACK_SAMPLES;
                const sx = Math.floor((x + dx * t) / this.cellSize);
                const sy = Math.floor((y + dy * t) / this.cellSize);
                const sz = Math.floor((z + dz * t) / this.cellSize);
                if (sx !== lastX || sy !== lastY || sz !== lastZ) {
                    this.insertToCell(sx, sy, sz, item);
                    lastX = sx; lastY = sy; lastZ = sz;
                }
            }
            return;
        }

        // Walk until we reach target cell
        // Limit iterations to prevent hanging on weird inputs
        let limit = 0;
        const maxSteps = fullSpan + 10;

        while ((cx !== targetX || cy !== targetY || cz !== targetZ) && limit < maxSteps) {
            limit++;
            if (tMaxX < tMaxY) {
                if (tMaxX < tMaxZ) {
                    cx += stepX;
                    tMaxX += tDeltaX;
                } else {
                    cz += stepZ;
                    tMaxZ += tDeltaZ;
                }
            } else {
                if (tMaxY < tMaxZ) {
                    cy += stepY;
                    tMaxY += tDeltaY;
                } else {
                    cz += stepZ;
                    tMaxZ += tDeltaZ;
                }
            }
            this.insertToCell(cx, cy, cz, item);
        }
    }

    remove(id: string) {
        if (this.suspended || this.pendingRebuild) return;
        const entries = this.itemToKeys.get(id);
        if (!entries) return;

        for (const { key, item } of entries) {
            const cell = this.grid.get(key);
            if (cell) {
                cell.delete(item);
                if (cell.size === 0) {
                    this.grid.delete(key);
                }
            }
        }
        this.itemToKeys.delete(id);
    }

    update(item: SpatialItem) {
        this.remove(item.id);
        this.insert(item);
    }

    query(position: Vector3, radius: number): SpatialItem[] {
        this.settle();
        const min = new Vector3(position.x - radius, position.y - radius, position.z - radius);
        const max = new Vector3(position.x + radius, position.y + radius, position.z + radius);

        // Naive box query can still iterate keys for now, as query() is used less frequently than raycast
        // Or we could upgrade this to checking min/max cells.
        const minCx = Math.floor(min.x / this.cellSize);
        const minCy = Math.floor(min.y / this.cellSize);
        const minCz = Math.floor(min.z / this.cellSize);
        const maxCx = Math.floor(max.x / this.cellSize);
        const maxCy = Math.floor(max.y / this.cellSize);
        const maxCz = Math.floor(max.z / this.cellSize);

        const results: SpatialItem[] = [];
        const visited = new Set<string>();

        for (let x = minCx; x <= maxCx; x++) {
            for (let y = minCy; y <= maxCy; y++) {
                for (let z = minCz; z <= maxCz; z++) {
                    const cell = this.grid.get(cellKey(x, y, z));
                    if (cell) {
                        for (const item of cell) {
                            if (!visited.has(item.id)) {
                                // Simple distance check
                                // For edges, position is centroid? Or just include if any part is in?
                                // Let's include everything found.
                                results.push(item);
                                visited.add(item.id);
                            }
                        }
                    }
                }
            }
        }
        return results;
    }

    queryBox(min: Vector3, max: Vector3): SpatialItem[] {
        this.settle();
        const minCx = Math.floor(min.x / this.cellSize);
        const minCy = Math.floor(min.y / this.cellSize);
        const minCz = Math.floor(min.z / this.cellSize);
        const maxCx = Math.floor(max.x / this.cellSize);
        const maxCy = Math.floor(max.y / this.cellSize);
        const maxCz = Math.floor(max.z / this.cellSize);

        const results: SpatialItem[] = [];
        const visited = new Set<string>();

        for (let x = minCx; x <= maxCx; x++) {
            for (let y = minCy; y <= maxCy; y++) {
                for (let z = minCz; z <= maxCz; z++) {
                    const cell = this.grid.get(cellKey(x, y, z));
                    if (cell) {
                        for (const item of cell) {
                            if (!visited.has(item.id)) {
                                // Simple AABB check could be added here for precision
                                // Check if item 'intersects' the box?
                                // For now, broadphase return is fine, refine in caller.
                                results.push(item);
                                visited.add(item.id);
                            }
                        }
                    }
                }
            }
        }
        return results;
    }

    /**
     * World-space box around every occupied cell, or `null` for an empty
     * index. Conservative in the same way as the cell bounds it is built
     * from: grown on insert, never shrunk on remove.
     */
    getOccupiedBounds(): { min: Vector3; max: Vector3 } | null {
        this.settle();
        if (this.grid.size === 0) return null;
        return {
            min: new Vector3(this.minCx, this.minCy, this.minCz).multiplyScalar(this.cellSize),
            max: new Vector3(this.maxCx + 1, this.maxCy + 1, this.maxCz + 1).multiplyScalar(this.cellSize),
        };
    }

    /**
     * 3D DDA ray traversal with radius (thick ray): every item in a cell
     * within `radius` (Chebyshev, in cells) of a cell the ray crosses.
     *
     * `far` is clipped to the occupied-cell box, so a large or infinite
     * `far` costs nothing extra; the absolute 100 000-unit cap below is the
     * runaway guard. The cost that DOES grow is the radius: each step
     * probes a (2r+1)² slab, so a caller whose radius scales with the view
     * (a screen aperture converted to world units) should pass a `budget`.
     */
    raycast(rayOrigin: Vector3, rayDirection: Vector3, near: number, far: number, radius: number = 0, budget?: RaycastBudget): SpatialItem[] {
        this.settle();
        const results: SpatialItem[] = [];
        const visited = new Set<string>();
        const stats: RaycastStats = { steps: 0, cellProbes: 0, requestedCellRadius: 0, cellRadius: 0 };
        this.lastRaycastStats = stats;

        // Normalize direction
        const dir = rayDirection.clone().normalize();

        const dirX = dir.x === 0 ? RAY_DIRECTION_ZERO_SUBSTITUTE : dir.x;
        const dirY = dir.y === 0 ? RAY_DIRECTION_ZERO_SUBSTITUTE : dir.y;
        const dirZ = dir.z === 0 ? RAY_DIRECTION_ZERO_SUBSTITUTE : dir.z;

        const start = rayOrigin.clone().add(dir.clone().multiplyScalar(near));

        let cx = Math.floor(start.x / this.cellSize);
        let cy = Math.floor(start.y / this.cellSize);
        let cz = Math.floor(start.z / this.cellSize);

        const stepX = Math.sign(dirX);
        const stepY = Math.sign(dirY);
        const stepZ = Math.sign(dirZ);

        const tDeltaX = Math.abs(this.cellSize / dirX);
        const tDeltaY = Math.abs(this.cellSize / dirY);
        const tDeltaZ = Math.abs(this.cellSize / dirZ);

        let tMaxX = stepX > 0 ? ((cx + 1) * this.cellSize - start.x) / dirX : (cx * this.cellSize - start.x) / dirX;
        let tMaxY = stepY > 0 ? ((cy + 1) * this.cellSize - start.y) / dirY : (cy * this.cellSize - start.y) / dirY;
        let tMaxZ = stepZ > 0 ? ((cz + 1) * this.cellSize - start.z) / dirZ : (cz * this.cellSize - start.z) / dirZ;

        if (tMaxX < 0) tMaxX += tDeltaX;
        if (tMaxY < 0) tMaxY += tDeltaY;
        if (tMaxZ < 0) tMaxZ += tDeltaZ;

        // Radius in cells. `let`: a budget may reduce it once the clipped
        // walk length is known (below).
        const requestedCellRadius = Number.isFinite(radius) ? Math.max(0, Math.ceil(radius / this.cellSize)) : 0;
        let cellRadius = requestedCellRadius;
        stats.requestedCellRadius = requestedCellRadius;
        stats.cellRadius = cellRadius;

        // Clip [near, far] to the occupied-cell AABB expanded by the
        // search radius (slab test). An empty index, or a ray that misses
        // the box entirely, returns nothing without walking a single cell.
        if (this.grid.size === 0) return results;
        const tFarCap = Math.min(far - near, 100_000);
        const clipFor = (r: number): { tEnter: number; tExit: number } | null => {
            const pad = (r + 1) * this.cellSize;
            const o = [start.x, start.y, start.z];
            const d = [dirX, dirY, dirZ];
            const lo = [this.minCx * this.cellSize - pad, this.minCy * this.cellSize - pad, this.minCz * this.cellSize - pad];
            const hi = [(this.maxCx + 1) * this.cellSize + pad, (this.maxCy + 1) * this.cellSize + pad, (this.maxCz + 1) * this.cellSize + pad];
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
                this.maxCx - this.minCx + 1,
                this.maxCy - this.minCy + 1,
                this.maxCz - this.minCz + 1,
            ];
            const dAbs = [Math.abs(dirX), Math.abs(dirY), Math.abs(dirZ)];
            const predict = (r: number): number => {
                const c = clipFor(r);
                if (!c) return 0;
                const len = Math.max(0, c.tExit - c.tEnter);
                const w = ext.map(e => Math.min(2 * r + 1, e));
                const stepsOn = dAbs.map(k => Math.ceil((len * k) / this.cellSize) + 1);
                return w[0] * w[1] * w[2]
                    + stepsOn[0] * w[1] * w[2]
                    + stepsOn[1] * w[0] * w[2]
                    + stepsOn[2] * w[0] * w[1];
            };
            let floor = Math.min(cellRadius, Math.max(0, Math.ceil(budget.minRadius / this.cellSize)));
            // Under unit cells the floor gives way, down to its unit-cell
            // size, past 8 budgets (`SpatialIndex.FLOOR_PROBE_CAP`).
            const unitFloor = Math.min(floor, Math.max(0, Math.ceil(budget.minRadius)));
            const cap = budget.maxCellProbes * 8;
            if (floor > unitFloor && predict(floor) > cap) {
                let lo = unitFloor;
                let hi = floor;
                while (hi - lo > 1) {
                    const mid = (lo + hi) >> 1;
                    if (predict(mid) <= cap) lo = mid; else hi = mid;
                }
                floor = lo;
            }
            if (predict(cellRadius) > budget.maxCellProbes) {
                let lo = floor;            // always allowed
                let hi = cellRadius;       // known not to fit
                while (hi - lo > 1) {
                    const mid = (lo + hi) >> 1;
                    if (predict(mid) <= budget.maxCellProbes) lo = mid; else hi = mid;
                }
                cellRadius = lo;
                stats.cellRadius = cellRadius;
            }
        }

        const clip = clipFor(cellRadius);
        if (!clip) return results;
        const { tEnter, tExit } = clip;
        if (tEnter > 0) {
            // Advance the start point to the box entry so the walk begins
            // where the geometry can be.
            start.addScaledVector(dir, tEnter);
            cx = Math.floor(start.x / this.cellSize);
            cy = Math.floor(start.y / this.cellSize);
            cz = Math.floor(start.z / this.cellSize);
            tMaxX = stepX > 0 ? ((cx + 1) * this.cellSize - start.x) / dirX : (cx * this.cellSize - start.x) / dirX;
            tMaxY = stepY > 0 ? ((cy + 1) * this.cellSize - start.y) / dirY : (cy * this.cellSize - start.y) / dirY;
            tMaxZ = stepZ > 0 ? ((cz + 1) * this.cellSize - start.z) / dirZ : (cz * this.cellSize - start.z) / dirZ;
            if (tMaxX < 0) tMaxX += tDeltaX;
            if (tMaxY < 0) tMaxY += tDeltaY;
            if (tMaxZ < 0) tMaxZ += tDeltaZ;
        }
        const clippedDist = Math.max(0, tExit - tEnter);

        // Occupied-box clamps for the neighborhood loops. A cell outside
        // the box is empty by construction, so skipping it changes no
        // result — it only stops a wide radius probing thin air (a flat
        // model's z-extent is one cell, not 2r+1).
        const loX = this.minCx, hiX = this.maxCx;
        const loY = this.minCy, hiY = this.maxCy;
        const loZ = this.minCz, hiZ = this.maxCz;

        const collectCell = (x: number, y: number, z: number) => {
            stats.cellProbes++;
            const cell = this.grid.get(cellKey(x, y, z));
            if (!cell) return;
            for (const item of cell) {
                if (!visited.has(item.id)) {
                    results.push(item);
                    visited.add(item.id);
                }
            }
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
                if (x < loX || x > hiX) return;
                for (let y = y0; y <= y1; y++)
                    for (let z = z0; z <= z1; z++) collectCell(x, y, z);
            } else if (axis === 1) {
                const y = baseCy + sign * r;
                if (y < loY || y > hiY) return;
                for (let x = x0; x <= x1; x++)
                    for (let z = z0; z <= z1; z++) collectCell(x, y, z);
            } else {
                const z = baseCz + sign * r;
                if (z < loZ || z > hiZ) return;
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
        const MAX_STEPS = Math.ceil(dist / this.cellSize) * 3 + 100;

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

        return results;
    }

    clear() {
        this.pendingRebuild = null;
        this.grid.clear();
        this.itemToKeys.clear();
        this.minCx = this.minCy = this.minCz = Infinity;
        this.maxCx = this.maxCy = this.maxCz = -Infinity;
    }
}
