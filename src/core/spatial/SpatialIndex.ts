import { Vector3 } from '../math/linear';
import { walkRay } from './rayWalk';

/** @internal */
export interface SpatialItem {
    /** The entity's id. */ id: string;
    /** Where the item is: a vertex's position, or a point of an edge or face. */ position: Vector3;
    /** Which kind of entity the item is. */ type: 'vertex' | 'edge' | 'face';
    /** An edge's start. */ start?: Vector3;
    /** An edge's end. */ end?: Vector3;
}

/**
 * Optional work bound for a thick-ray query. See {@link SpatialIndex.raycast}.
 * @internal
 */
export interface RaycastBudget {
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
export interface RaycastStats {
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
 * A cell coordinate as an `Int32Array` holds it. Coordinates past
 * ±(2³¹ − 1) cells (a point a billion units out, with unit cells) are
 * clamped to that bound, and a NaN coordinate has a cell of its own at
 * −2³¹: beyond the bound, cells merge, which only widens a broad phase.
 */
function cellCoord(c: number): number {
    if (c !== c) return -2147483648;
    return c > 2147483647 ? 2147483647 : c < -2147483647 ? -2147483647 : c;
}

/** A cell's hash, for the open-addressed cell table. */
function cellHash(cx: number, cy: number, cz: number): number {
    return (Math.imul(cx, 0x9e3779b1) ^ Math.imul(cy, 0x85ebca77) ^ Math.imul(cz, 0xc2b2ae3d)) >>> 0;
}

/** An id's hash (FNV-1a), for the open-addressed id table. */
function idHash(id: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
    return h >>> 0;
}

const NONE = -1;

/** A slot's item: the object itself, or only the id of a mesh entity. */
const HELD = 0;
const VERTEX = 1;
const EDGE = 2;

/**
 * Where an index's vertex and edge items come from, when its owner can
 * make them again (ADR-122 P1 slice 2). An item `holds` approves is kept
 * as its id only, and `make` builds it when a query returns it. `make`
 * returns `undefined` for an entity that is gone: the query leaves it out.
 * @internal
 */
export interface SpatialItemSource {
    /** Whether the owner can make `item` again, so the index may keep only its id. */ holds(item: SpatialItem): boolean;
    /** Make the item with this id again, or `undefined` when its entity is gone. */ make(id: string, type: 'vertex' | 'edge'): SpatialItem | undefined;
}

/** `a` with room for index `need`, half as large again when it grows. */
function room(a: Int32Array<ArrayBuffer>, need: number): Int32Array<ArrayBuffer> {
    if (need < a.length) return a;
    const b = new Int32Array(Math.max(need + 1, a.length + (a.length >> 1)));
    b.set(a);
    return b;
}

/** An empty open-addressed table of `size` (a power of two) buckets. */
function emptyTable(size: number): Int32Array<ArrayBuffer> {
    return new Int32Array(size).fill(NONE);
}

/**
 * A uniform grid over the mesh's items, for the broad phase of picking,
 * snapping and the kernel's coincidence queries.
 *
 * ADR-122 P1: the grid is held flat. An inserted item gets a slot, found
 * from its id in an open-addressed `Int32Array`; a cell gets an index,
 * found from its coordinates the same way; and each (item, cell) pair is
 * an entry in `Int32Array` columns, threaded on two lists: the cell's
 * items, in insertion order, and the item's cells. A vertex or edge item
 * its owner can make again (`itemSource`) is kept as its id.
 * Removing an item unlinks its entries from their cells directly, as the
 * reverse map of `{ key, item }` objects did. A cell's items come back in
 * the order a `Set` of them gave, so every query returns the same items in
 * the same order as before (`SpatialIndex.equivalence.test.ts`).
 * @internal
 */
export class SpatialIndex {
    private _cellSize: number;
    /** The edge of a grid cell, in the index's units. */
    get cellSize(): number { return this._cellSize; }

    // Items, by slot. One slot per `insert` call; `idTable` finds an id's
    // first, and `slotSameId` chains the rest, so `remove(id)` finds them all.
    // A slot `itemSource` can rebuild holds the id string, and `slotKind`
    // says which entity it names (`HELD` when the slot holds the object).
    private slotItem: (SpatialItem | string | undefined)[] = [];
    private slotKind: Uint8Array<ArrayBuffer> = new Uint8Array(64);
    private slotFirst = new Int32Array(64);
    private slotSameId = new Int32Array(64);
    private slotHash = new Int32Array(64);
    // The gather (`nextGather`) a slot was last collected in, and whether
    // its id has other slots (then the gather dedupes it by id).
    private slotStamp = new Int32Array(64);
    private slotMulti: Uint8Array<ArrayBuffer> = new Uint8Array(64);
    private gather = 0;
    private freeSlots: number[] = [];
    private slotTop = 0;
    // The slot being inserted: its last entry and its count of cells.
    private insLast = NONE;
    private insCount = 0;

    // The first slot of each id, open-addressed by `idHash` with linear
    // probing; the id itself is read from the slot, so the table is one
    // `Int32Array` (a `Map` of string keys cost ~46 B an entry).
    private idTable = emptyTable(64);
    private idCount = 0;

    // Cells, by index, with their coordinates; open-addressed the same way
    // in `cellTable`.
    private cellTable = emptyTable(64);
    private cellCount = 0;
    private cellX = new Int32Array(64);
    private cellY = new Int32Array(64);
    private cellZ = new Int32Array(64);
    private cellHead = new Int32Array(64);
    private cellTail = new Int32Array(64);
    // Whether a cell's list may be out of the order `orderOf` gives (see
    // `setOrder`): it is sorted before it is next read.
    private cellUnsorted = new Int32Array(64);
    private cellTop = 0;
    private freeCells: number[] = [];

    // Entries: one per (item slot, cell). `entryPrev`/`entryNext` thread
    // the cell's list; `entryItemNext` the slot's. Free entries are chained
    // through `entryNext` from `freeEntry`.
    private entrySlot = new Int32Array(256);
    private entryCell = new Int32Array(256);
    private entryPrev = new Int32Array(256);
    private entryNext = new Int32Array(256);
    private entryItemNext = new Int32Array(256);
    private entryTop = 0;
    private freeEntry = NONE;

    // Cells of the slot being inserted, once it is in more than
    // `DEDUPE_SCAN` of them: a curved edge's segments share cells, and an
    // item is registered in a cell once.
    private dedupe: Set<number> | null = null;
    private static readonly DEDUPE_SCAN = 32;

    // Occupied-cell bounding box (cell coordinates, inclusive). Grown on
    // insert, never shrunk on remove (conservative), reset on clear() and
    // when the grid empties. `raycast` clips the ray to this box, so a
    // query never walks the empty cells past the model.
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
     * memory. Mirrors the `raycast` `ABSOLUTE_MAX_DIST = 100_000`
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
        this._cellSize = cellSize;
    }

    /**
     * Bumped by every change to what the index holds (an insert, a remove,
     * a clear, a trim): a reader that kept an answer from the index knows
     * the answer still stands while this has not moved.
     */
    get edits(): number {
        return this._edits;
    }
    private _edits = 0;

    /** Empty the index and give it cells of `cellSize`. */
    setCellSize(cellSize: number): void {
        this.clear();
        this._cellSize = cellSize;
    }

    private insertAt(x: number, y: number, z: number, slot: number): void {
        this.insertToCell(
            Math.floor(x / this._cellSize), Math.floor(y / this._cellSize), Math.floor(z / this._cellSize), slot,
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

    /** The index of the cell at (cx, cy, cz), or `NONE`. */
    private findCell(cx: number, cy: number, cz: number): number {
        if (this.cellCount === 0) return NONE;
        cx = cellCoord(cx); cy = cellCoord(cy); cz = cellCoord(cz);
        const t = this.cellTable, mask = t.length - 1;
        for (let i = cellHash(cx, cy, cz) & mask; ; i = (i + 1) & mask) {
            const c = t[i];
            if (c === NONE) return NONE;
            if (this.cellX[c] === cx && this.cellY[c] === cy && this.cellZ[c] === cz) return c;
        }
    }

    /** Put `cell` in the cell table (it is not there). */
    private tableCell(cell: number): void {
        const t = this.cellTable, mask = t.length - 1;
        let i = cellHash(this.cellX[cell], this.cellY[cell], this.cellZ[cell]) & mask;
        while (t[i] !== NONE) i = (i + 1) & mask;
        t[i] = cell;
    }

    /** Take the emptied `cell` out of the cell table, and free it. */
    private dropCell(cell: number): void {
        const t = this.cellTable, mask = t.length - 1;
        let i = cellHash(this.cellX[cell], this.cellY[cell], this.cellZ[cell]) & mask;
        while (t[i] !== cell) i = (i + 1) & mask;
        // Backward-shift deletion: pull each later member of the probe run
        // that hashes at or before the hole into it.
        for (let j = (i + 1) & mask; t[j] !== NONE; j = (j + 1) & mask) {
            const c = t[j];
            const k = cellHash(this.cellX[c], this.cellY[c], this.cellZ[c]) & mask;
            if (((j - k) & mask) >= ((j - i) & mask)) { t[i] = c; i = j; }
        }
        t[i] = NONE;
        this.cellCount--;
        this.freeCells.push(cell);
    }

    private insertToCell(cx: number, cy: number, cz: number, slot: number) {
        let cell = this.findCell(cx, cy, cz);
        if (cell === NONE) {
            cell = this.freeCells.length > 0 ? this.freeCells.pop()! : this.cellTop++;
            if (cell >= this.cellHead.length) {
                this.cellHead = room(this.cellHead, cell);
                this.cellTail = room(this.cellTail, cell);
                this.cellUnsorted = room(this.cellUnsorted, cell);
                this.cellX = room(this.cellX, cell);
                this.cellY = room(this.cellY, cell);
                this.cellZ = room(this.cellZ, cell);
            }
            this.cellHead[cell] = NONE;
            this.cellTail[cell] = NONE;
            this.cellUnsorted[cell] = 0;
            this.cellX[cell] = cellCoord(cx);
            this.cellY[cell] = cellCoord(cy);
            this.cellZ[cell] = cellCoord(cz);
            if (++this.cellCount * 4 > this.cellTable.length * 3) {
                this.cellTable = emptyTable(this.cellTable.length * 2);
                for (let c = 0; c < this.cellTop; c++) {
                    if (c !== cell && this.cellHead[c] !== NONE) this.tableCell(c);
                }
            }
            this.tableCell(cell);
            this.growBounds(cx, cy, cz);
        } else if (this.slotHasCell(slot, cell)) {
            // A curved edge is walked segment by segment, and consecutive
            // segments share a cell: register the item in a cell once.
            return;
        }

        let e = this.freeEntry;
        if (e !== NONE) {
            this.freeEntry = this.entryNext[e];
        } else {
            e = this.entryTop++;
            this.entrySlot = room(this.entrySlot, e);
            this.entryCell = room(this.entryCell, e);
            this.entryPrev = room(this.entryPrev, e);
            this.entryNext = room(this.entryNext, e);
            this.entryItemNext = room(this.entryItemNext, e);
        }
        this.entrySlot[e] = slot;
        this.entryCell[e] = cell;

        // Append to the cell's list, so its items keep insertion order
        // (and, under `orderOf`, sort it when next read unless the items
        // arrive in order).
        const tail = this.cellTail[cell];
        if (tail !== NONE && this.orderOf && !this.inOrder) this.cellUnsorted[cell] = 1;
        this.entryPrev[e] = tail;
        this.entryNext[e] = NONE;
        if (tail === NONE) this.cellHead[cell] = e; else this.entryNext[tail] = e;
        this.cellTail[cell] = e;

        // And to the slot's.
        this.entryItemNext[e] = NONE;
        const last = this.insLast;
        if (last === NONE) this.slotFirst[slot] = e; else this.entryItemNext[last] = e;
        this.insLast = e;
        const n = ++this.insCount;
        if (this.dedupe) this.dedupe.add(cell);
        else if (n > SpatialIndex.DEDUPE_SCAN) {
            this.dedupe = new Set();
            for (let f = this.slotFirst[slot]; f !== NONE; f = this.entryItemNext[f]) this.dedupe.add(this.entryCell[f]);
        }
    }

    /** Whether `slot` is already registered in `cell`. */
    /**
     * Where vertex and edge items come from (`HalfEdgeMesh` installs
     * itself). Without one the index keeps every item object, as before.
     */
    itemSource: SpatialItemSource | null = null;

    private slotHasCell(slot: number, cell: number): boolean {
        if (this.dedupe) return this.dedupe.has(cell);
        const last = this.insLast;
        if (last === NONE) return false;
        if (this.entryCell[last] === cell) return true;
        for (let e = this.slotFirst[slot]; e !== NONE; e = this.entryItemNext[e]) {
            if (this.entryCell[e] === cell) return true;
        }
        return false;
    }

    /** A fresh slot for `item`, chained onto the slots of its id. */
    private newSlot(item: SpatialItem): number {
        const slot = this.freeSlots.length > 0 ? this.freeSlots.pop()! : this.slotTop++;
        if (slot >= this.slotFirst.length) {
            this.slotFirst = room(this.slotFirst, slot);
            this.slotSameId = room(this.slotSameId, slot);
            this.slotHash = room(this.slotHash, slot);
        }
        if (slot >= this.slotKind.length) {
            const k = new Uint8Array(Math.max(slot + 1, this.slotKind.length * 2));
            k.set(this.slotKind);
            this.slotKind = k;
        }
        if (slot >= this.slotStamp.length) this.slotStamp = room(this.slotStamp, slot);
        if (slot >= this.slotMulti.length) {
            const m = new Uint8Array(Math.max(slot + 1, this.slotMulti.length * 2));
            m.set(this.slotMulti);
            this.slotMulti = m;
        }
        this.slotStamp[slot] = 0;
        this.slotMulti[slot] = 0;
        const kind = item.type === 'face' || !this.itemSource?.holds(item) ? HELD
            : item.type === 'vertex' ? VERTEX : EDGE;
        this.slotKind[slot] = kind;
        this.slotItem[slot] = kind === HELD ? item : item.id;
        this.slotFirst[slot] = NONE;
        this.insLast = NONE;
        this.insCount = 0;
        // Appended, so the id's slots keep the order they were inserted in.
        this.slotSameId[slot] = NONE;
        const hash = idHash(item.id);
        this.slotHash[slot] = hash;
        const at = this.findId(item.id, hash);
        if (this.idTable[at] === NONE) {
            this.idTable[at] = slot;
            if (++this.idCount * 4 > this.idTable.length * 3) this.growIdTable();
        } else {
            const head = this.idTable[at];
            let s = head;
            this.slotMulti[s] = 1;
            while (this.slotSameId[s] !== NONE) { s = this.slotSameId[s]; this.slotMulti[s] = 1; }
            this.slotSameId[s] = slot;
            this.slotMulti[slot] = 1;
        }
        return slot;
    }

    /** The id a slot holds. */
    private idOf(slot: number): string {
        const held = this.slotItem[slot]!;
        return typeof held === 'string' ? held : held.id;
    }

    /** The id table's bucket for `id`: its first slot, or the empty bucket where it would go. */
    private findId(id: string, hash: number): number {
        const t = this.idTable, mask = t.length - 1;
        for (let i = hash & mask; ; i = (i + 1) & mask) {
            const s = t[i];
            if (s === NONE || (this.slotHash[s] === (hash | 0) && this.idOf(s) === id)) return i;
        }
    }

    private growIdTable(): void {
        const old = this.idTable;
        const t = this.idTable = emptyTable(old.length * 2), mask = t.length - 1;
        for (const s of old) {
            if (s === NONE) continue;
            let i = this.slotHash[s] & mask;
            while (t[i] !== NONE) i = (i + 1) & mask;
            t[i] = s;
        }
    }

    /** Empty bucket `i` of the id table (backward-shift deletion). */
    private dropIdAt(i: number): void {
        const t = this.idTable, mask = t.length - 1;
        for (let j = (i + 1) & mask; t[j] !== NONE; j = (j + 1) & mask) {
            const s = t[j];
            const k = this.slotHash[s] & mask;
            if (((j - k) & mask) >= ((j - i) & mask)) { t[i] = s; i = j; }
        }
        t[i] = NONE;
        this.idCount--;
    }

    /** Drop a slot that ended up in no cell (nothing to index). */
    private dropEmptySlot(slot: number, id: string): void {
        const at = this.findId(id, this.slotHash[slot]);
        const head = this.idTable[at];
        if (head === slot) {
            if (this.slotSameId[slot] === NONE) this.dropIdAt(at);
            else this.idTable[at] = this.slotSameId[slot];
        } else {
            let s = head;
            while (this.slotSameId[s] !== slot) s = this.slotSameId[s];
            this.slotSameId[s] = this.slotSameId[slot];
        }
        this.slotItem[slot] = undefined;
        this.freeSlots.push(slot);
    }

    /**
     * Where a CURVED edge really runs, asked for by id whenever an edge
     * item is inserted. `path` is the polyline the item is rasterized
     * along in place of the straight `start → end` walk; `also` are extra
     * points whose cells the item is put in (an arc's center: its center
     * snap is asked for there, a whole radius from the arc). `null`, or no
     * resolver, keeps the straight walk.
     *
     * The owner of the edges (`HalfEdgeMesh`) installs it, so every edge
     * insert and update is covered. Without it a curved edge is indexed
     * along its chord, and a query beside the curve does not find it.
     */
    edgeShape: ((id: string) => {
        /** The polyline the edge item is rasterized along. */ path: readonly Vector3[];
        /** Extra points whose cells the item is put in. */ also?: readonly Vector3[] } | null) | null = null;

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

    /** Add an item. An edge item is filed in the cells its segment or curve crosses. */ insert(item: SpatialItem) {
        this._edits++;
        if (this.suspended || this.pendingRebuild) return;
        const slot = this.newSlot(item);
        this.dedupe = null;
        if (item.type === 'edge' && (item as any).start && (item as any).end) {
            const shape = this.edgeShape ? this.edgeShape(item.id) : null;
            if (shape && shape.path.length >= 2) {
                // The cap holds for the whole curve, not each of its
                // segments: a circle of radius ~1e5–1e6 cells has segments
                // each under `MAX_EDGE_CELLS` and millions of cells in all,
                // which froze the app for seconds on one `makeCircleEdge`.
                // Over the cap, every segment is sampled, the
                // cap's worth of samples shared out by the cells each spans.
                const path = shape.path;
                let total = 0;
                for (let i = 0; i + 1 < path.length; i++) total += this.cellSpan(path[i], path[i + 1]);
                const over = total > SpatialIndex.MAX_EDGE_CELLS;
                for (let i = 0; i + 1 < path.length; i++) {
                    const samples = over
                        ? Math.max(1, Math.floor(SpatialIndex.MAX_EDGE_CELLS * this.cellSpan(path[i], path[i + 1]) / total))
                        : undefined;
                    this.insertEdge(slot, path[i], path[i + 1], samples);
                }
                for (const p of shape.also ?? []) {
                    this.insertAt(p.x, p.y, p.z, slot);
                }
            } else {
                this.insertEdge(slot, (item as any).start, (item as any).end);
            }
        } else {
            // Default: Index by single position (Vertex/Face centroid)
            this.insertAt(item.position.x, item.position.y, item.position.z, slot);
        }
        this.dedupe = null;
        if (this.insCount === 0) this.dropEmptySlot(slot, item.id);
    }

    /** The Manhattan count of cells the exact walk from `a` to `b` steps through. */
    private cellSpan(a: Vector3, b: Vector3): number {
        const c = this._cellSize;
        return Math.abs(Math.floor(b.x / c) - Math.floor(a.x / c))
            + Math.abs(Math.floor(b.y / c) - Math.floor(a.y / c))
            + Math.abs(Math.floor(b.z / c) - Math.floor(a.z / c));
    }

    // Rasterize 3D line segment into grid cells. With `samples`, the
    // segment is sampled at that many points instead of walked (the
    // bounded fallback), whatever its span.
    private insertEdge(slot: number, start: Vector3, end: Vector3, samples?: number) {
        // 3D Bresenham / DDA to find all cells intersected by segment
        const x = start.x;
        const y = start.y;
        const z = start.z;

        const cellX = Math.floor(x / this._cellSize);
        const cellY = Math.floor(y / this._cellSize);
        const cellZ = Math.floor(z / this._cellSize);

        const targetX = Math.floor(end.x / this._cellSize);
        const targetY = Math.floor(end.y / this._cellSize);
        const targetZ = Math.floor(end.z / this._cellSize);

        // Direction indicators
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const dz = end.z - start.z;

        const stepX = dx > 0 ? 1 : -1;
        const stepY = dy > 0 ? 1 : -1;
        const stepZ = dz > 0 ? 1 : -1;

        // tDelta: how far we move along the ray to cross a cell boundary in each dimension
        const tDeltaX = dx !== 0 ? Math.abs(this._cellSize / dx) : Infinity;
        const tDeltaY = dy !== 0 ? Math.abs(this._cellSize / dy) : Infinity;
        const tDeltaZ = dz !== 0 ? Math.abs(this._cellSize / dz) : Infinity;

        // tMax: how far we are along the ray to the *next* cell boundary
        // Initial distance to first boundary
        const DistX = stepX > 0 ? (cellX + 1) * this._cellSize - x : x - cellX * this._cellSize;
        const DistY = stepY > 0 ? (cellY + 1) * this._cellSize - y : y - cellY * this._cellSize;
        const DistZ = stepZ > 0 ? (cellZ + 1) * this._cellSize - z : z - cellZ * this._cellSize;

        let tMaxX = dx !== 0 ? Math.abs(DistX / dx) : Infinity;
        let tMaxY = dy !== 0 ? Math.abs(DistY / dy) : Infinity;
        let tMaxZ = dz !== 0 ? Math.abs(DistZ / dz) : Infinity;

        let cx = cellX;
        let cy = cellY;
        let cz = cellZ;

        // Insert initial cell
        this.insertToCell(cx, cy, cz, slot);

        // The Manhattan cell span the exact DDA would walk. For a sane
        // edge this is small; a vertex typed/dragged to a huge magnitude
        // (the gizmo prompt makes ~1e9 trivially reachable) makes it
        // ~1e9 — an exhaustive rasterization that hard-freezes the app.
        const fullSpan = Math.abs(targetX - cellX)
            + Math.abs(targetY - cellY)
            + Math.abs(targetZ - cellZ);

        if (samples !== undefined || fullSpan > SpatialIndex.MAX_EDGE_CELLS) {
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
            const n = samples ?? SpatialIndex.EDGE_FALLBACK_SAMPLES;
            let lastX = cx, lastY = cy, lastZ = cz;
            for (let i = 1; i <= n; i++) {
                const t = i / n;
                const sx = Math.floor((x + dx * t) / this._cellSize);
                const sy = Math.floor((y + dy * t) / this._cellSize);
                const sz = Math.floor((z + dz * t) / this._cellSize);
                if (sx !== lastX || sy !== lastY || sz !== lastZ) {
                    this.insertToCell(sx, sy, sz, slot);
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
            this.insertToCell(cx, cy, cz, slot);
        }
    }

    /** Take out the item with this id. */ remove(id: string) {
        this._edits++;
        if (this.suspended || this.pendingRebuild) return;
        if (this.idCount === 0) return;
        const at = this.findId(id, idHash(id));
        const head = this.idTable[at];
        if (head === NONE) return;
        this.dropIdAt(at);
        let slot: number = head;
        while (slot !== NONE) {
            let e = this.slotFirst[slot];
            while (e !== NONE) {
                const nextOfItem = this.entryItemNext[e];
                const cell = this.entryCell[e];
                const prev = this.entryPrev[e], next = this.entryNext[e];
                if (prev === NONE) this.cellHead[cell] = next; else this.entryNext[prev] = next;
                if (next === NONE) this.cellTail[cell] = prev; else this.entryPrev[next] = prev;
                if (this.cellHead[cell] === NONE) this.dropCell(cell);
                else if (this.orderOf) this.cellUnsorted[cell] = 1;
                this.entryNext[e] = this.freeEntry;
                this.freeEntry = e;
                e = nextOfItem;
            }
            const nextSlot: number = this.slotSameId[slot];
            this.slotItem[slot] = undefined;
            this.freeSlots.push(slot);
            slot = nextSlot;
        }
    }

    /** Every item in `cell` not yet in `visited`, appended to `results`. */
    /** Start a gather: every slot's stamp is now stale. */
    private nextGather(): void {
        this.gather = (this.gather + 1) | 0;
        if (this.gather === 0) {
            // Wrapped: no stamp may already read as the new gather.
            this.slotStamp.fill(0);
            this.gather = 1;
        }
    }

    private collectInto(cell: number, results: SpatialItem[], visited: Set<string>): void {
        this.visitInto(cell, visited, (id, held, slot) => {
            const item = held ?? this.itemSource?.make(id, this.slotKind[slot] === VERTEX ? 'vertex' : 'edge');
            if (item) results.push(item);
        });
    }

    /**
     * Every item in `cell` not yet in `visited` (or seen by its stamp this
     * gather), handed to `sink` as its id and, when the slot holds the item
     * itself, the item; `undefined` for an item kept as its id (made again
     * by `itemSource`), whose kind `slotKind[slot]` says.
     */
    private visitInto(cell: number, visited: Set<string>, sink: (id: string, held: SpatialItem | undefined, slot: number) => void): void {
        if (this.cellUnsorted[cell] !== 0) this.sortCell(cell);
        const gather = this.gather;
        for (let e = this.cellHead[cell]; e !== NONE; e = this.entryNext[e]) {
            const slot = this.entrySlot[e];
            const held = this.slotItem[slot]!;
            const id = typeof held === 'string' ? held : held.id;
            // An item is in several cells: a slot whose id has no other
            // slot is seen once per gather by its stamp, without hashing
            // its id; an id with several slots goes through `visited`.
            if (this.slotMulti[slot] === 0) {
                if (this.slotStamp[slot] === gather) continue;
                this.slotStamp[slot] = gather;
            } else {
                if (visited.has(id)) continue;
                visited.add(id);
            }
            sink(id, typeof held === 'string' ? undefined : held, slot);
        }
    }

    /** Move an item to where it is now. */ update(item: SpatialItem) {
        this.remove(item.id);
        this.insert(item);
    }

    /**
     * The order a cell holds its items in, by a key per item (lower
     * first, ties in insertion order); `null` (the default) keeps
     * insertion order. Under a key that does not depend on when an item
     * was filed, every query returns its items in an order that does not
     * depend on the index's edit history: an index edited item by item
     * answers as one built afresh does. A cell is sorted when it is next
     * read after an insert or a remove changed it.
     */
    private orderOf: ((id: string, type: SpatialItem['type']) => number) | null = null;

    /**
     * While `true`, items are being filed in `orderOf`'s order (a build
     * of the whole index), and an insert leaves its cells sorted.
     */
    inOrder = false;

    /**
     * Order every cell's items by `key` (see {@link orderOf}); every cell
     * is sorted again when next read. `null` returns to insertion order
     * for items filed from now on.
     */
    setOrder(key: ((id: string, type: SpatialItem['type']) => number) | null): void {
        if (this.orderOf === key) return;
        this.orderOf = key;
        if (key) for (let c = 0; c < this.cellTop; c++) if (this.cellHead[c] !== NONE) this.cellUnsorted[c] = 1;
    }

    /** Whether cells are ordered by a key ({@link setOrder}). */
    get ordered(): boolean {
        return this.orderOf !== null;
    }

    /**
     * Mark the cells of `id`'s items for sorting: its key changed (an
     * entity that moved in its owner's order) though its cells did not.
     */
    touch(id: string): void {
        if (!this.orderOf || this.idCount === 0) return;
        const at = this.findId(id, idHash(id));
        for (let slot = this.idTable[at]; slot !== NONE; slot = this.slotSameId[slot]) {
            for (let e = this.slotFirst[slot]; e !== NONE; e = this.entryItemNext[e]) this.cellUnsorted[this.entryCell[e]] = 1;
        }
    }

    /** The cells `id`'s items are in, as `x,y,z`, in filing order (for checks and messages). */
    cellsOf(id: string): string[] {
        const out: string[] = [];
        if (this.idCount === 0) return out;
        const at = this.findId(id, idHash(id));
        for (let slot = this.idTable[at]; slot !== NONE; slot = this.slotSameId[slot]) {
            for (let e = this.slotFirst[slot]; e !== NONE; e = this.entryItemNext[e]) {
                const c = this.entryCell[e];
                out.push(`${this.cellX[c]},${this.cellY[c]},${this.cellZ[c]}`);
            }
        }
        return out;
    }

    /** The item type a slot holds. */
    private typeOf(slot: number): SpatialItem['type'] {
        const kind = this.slotKind[slot];
        if (kind === VERTEX) return 'vertex';
        if (kind === EDGE) return 'edge';
        return (this.slotItem[slot] as SpatialItem).type;
    }

    /** Put `cell`'s list in `orderOf`'s order, ties as they stand. */
    private sortCell(cell: number): void {
        this.cellUnsorted[cell] = 0;
        const key = this.orderOf;
        if (!key) return;
        const entries: number[] = [];
        const keys: number[] = [];
        let sorted = true;
        for (let e = this.cellHead[cell]; e !== NONE; e = this.entryNext[e]) {
            const slot = this.entrySlot[e];
            const k = key(this.idOf(slot), this.typeOf(slot));
            if (keys.length > 0 && k < keys[keys.length - 1]) sorted = false;
            entries.push(e);
            keys.push(k);
        }
        if (sorted) return;
        const at = entries.map((_, i) => i).sort((a, b) => keys[a] - keys[b] || a - b);
        let prev = NONE;
        for (const i of at) {
            const e = entries[i];
            this.entryPrev[e] = prev;
            if (prev === NONE) this.cellHead[cell] = e; else this.entryNext[prev] = e;
            prev = e;
        }
        this.entryNext[prev] = NONE;
        this.cellTail[cell] = prev;
    }

    /** Every item in the cells within `radius` of `position`. The caller measures the distances itself. */ query(position: Vector3, radius: number): SpatialItem[] {
        this.settle();
        this.nextGather();
        const min = new Vector3(position.x - radius, position.y - radius, position.z - radius);
        const max = new Vector3(position.x + radius, position.y + radius, position.z + radius);

        // Only cells in the occupied box: a wide radius on fine cells walks none past the model.
        const minCx = Math.max(this.minCx, Math.floor(min.x / this._cellSize));
        const minCy = Math.max(this.minCy, Math.floor(min.y / this._cellSize));
        const minCz = Math.max(this.minCz, Math.floor(min.z / this._cellSize));
        const maxCx = Math.min(this.maxCx, Math.floor(max.x / this._cellSize));
        const maxCy = Math.min(this.maxCy, Math.floor(max.y / this._cellSize));
        const maxCz = Math.min(this.maxCz, Math.floor(max.z / this._cellSize));

        // Every item in each cell, whatever its distance: the caller refines.
        return this.collectBox(minCx, minCy, minCz, maxCx, maxCy, maxCz);
    }

    /** Every item in the cells the box from `min` to `max` meets. */ queryBox(min: Vector3, max: Vector3): SpatialItem[] {
        const results: SpatialItem[] = [];
        this.visitBox(min, max, (cell, visited) => this.collectInto(cell, results, visited));
        return results;
    }

    /**
     * The items {@link queryBox} returns, each handed to `visit` as its id
     * and type, without making the item: `item` is the item when the index
     * holds it, `undefined` when it is kept as its id (`itemSource`), and
     * then `type` is `'vertex'` or `'edge'`. The same items as `queryBox`
     * returns, but those kept as their id are not checked against
     * `itemSource`: the caller looks the id up itself.
     */
    visitBoxIds(min: Vector3, max: Vector3, visit: (id: string, type: SpatialItem['type'], item: SpatialItem | undefined) => void): void {
        this.visitBox(min, max, (cell, visited) => this.visitInto(cell, visited, (id, held, slot) => {
            visit(id, held ? held.type : this.slotKind[slot] === VERTEX ? 'vertex' : 'edge', held);
        }));
    }

    /** Settle, start a gather, and read each cell of the box ({@link collectBox}'s walk). */
    private visitBox(min: Vector3, max: Vector3, read: (cell: number, visited: Set<string>) => void): void {
        this.settle();
        this.nextGather();
        const minCx = Math.max(this.minCx, Math.floor(min.x / this._cellSize));
        const minCy = Math.max(this.minCy, Math.floor(min.y / this._cellSize));
        const minCz = Math.max(this.minCz, Math.floor(min.z / this._cellSize));
        const maxCx = Math.min(this.maxCx, Math.floor(max.x / this._cellSize));
        const maxCy = Math.min(this.maxCy, Math.floor(max.y / this._cellSize));
        const maxCz = Math.min(this.maxCz, Math.floor(max.z / this._cellSize));

        // Broad phase: the caller refines against the box.
        this.walkCells(minCx, minCy, minCz, maxCx, maxCy, maxCz, read);
    }

    /**
     * Every item in the cells of the inclusive cell box, gathered cell by
     * cell in (x, y, z) order (the caller has called `nextGather`).
     *
     * A box with more cells than the cell table has buckets reads the
     * occupied cells inside it off the table, sorted into the order the
     * walk visits them, instead of probing every cell of the box: the
     * same items in the same order, at a cost bounded by the occupied
     * cells. The walk's cost grows with the box's volume in cells, and
     * cells are a fixed size until the mesh is first settled
     * (`HalfEdgeMeshIO.settleAsLoaded`), so a query round one long edge
     * of a model built in mm walked billions of empty cells (a Skin
     * between two 2 m arcs, 61 s).
     */
    private collectBox(
        minCx: number, minCy: number, minCz: number, maxCx: number, maxCy: number, maxCz: number,
    ): SpatialItem[] {
        const results: SpatialItem[] = [];
        this.walkCells(minCx, minCy, minCz, maxCx, maxCy, maxCz, (cell, visited) => this.collectInto(cell, results, visited));
        return results;
    }

    /** Each occupied cell of the inclusive cell box, in (x, y, z) order, read by `read` ({@link collectBox}). */
    private walkCells(
        minCx: number, minCy: number, minCz: number, maxCx: number, maxCy: number, maxCz: number,
        read: (cell: number, visited: Set<string>) => void,
    ): void {
        const visited = new Set<string>();
        if (!(minCx <= maxCx && minCy <= maxCy && minCz <= maxCz)) return;
        const boxCells = (maxCx - minCx + 1) * (maxCy - minCy + 1) * (maxCz - minCz + 1);
        if (boxCells > this.cellTable.length) {
            // Cells hold clamped coordinates (`cellCoord`), monotone in
            // the coordinate, so the box clamps the same way.
            const x0 = cellCoord(minCx), y0 = cellCoord(minCy), z0 = cellCoord(minCz);
            const x1 = cellCoord(maxCx), y1 = cellCoord(maxCy), z1 = cellCoord(maxCz);
            const inBox: number[] = [];
            const t = this.cellTable;
            for (let i = 0; i < t.length; i++) {
                const c = t[i];
                if (c === NONE) continue;
                const cx = this.cellX[c], cy = this.cellY[c], cz = this.cellZ[c];
                if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1 && cz >= z0 && cz <= z1) inBox.push(c);
            }
            inBox.sort((a, b) => this.cellX[a] - this.cellX[b] || this.cellY[a] - this.cellY[b] || this.cellZ[a] - this.cellZ[b]);
            for (const c of inBox) read(c, visited);
            return;
        }
        for (let x = minCx; x <= maxCx; x++) {
            for (let y = minCy; y <= maxCy; y++) {
                for (let z = minCz; z <= maxCz; z++) {
                    const cell = this.findCell(x, y, z);
                    if (cell !== NONE) read(cell, visited);
                }
            }
        }
    }

    /**
     * World-space box around every occupied cell, or `null` for an empty
     * index. Conservative in the same way as the cell bounds it is built
     * from: grown on insert, never shrunk on remove.
     */
    occupiedBounds(): {
        /** The box's lowest corner. */ min: Vector3;
        /** The box's highest corner. */ max: Vector3 } | null {
        this.settle();
        if (this.cellCount === 0) return null;
        const s = this._cellSize, min = new Vector3(this.minCx, this.minCy, this.minCz).multiplyScalar(s);
        return { min, max: new Vector3(this.maxCx + 1, this.maxCy + 1, this.maxCz + 1).multiplyScalar(s) };
    }

    /** The earlier name of `occupiedBounds`, kept until 0.2.0. @deprecated Use `occupiedBounds`. */ getOccupiedBounds(): ReturnType<SpatialIndex['occupiedBounds']> { return this.occupiedBounds(); }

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
        this.nextGather();
        const results: SpatialItem[] = [];
        this.raycastInto(rayOrigin, rayDirection, near, far, radius, budget, results, new Set<string>());
        return results;
    }

    /**
     * {@link raycast} along one ray in pieces, each `[near, far]` with its
     * own radius (a thick ray that widens with depth, as a perspective
     * aperture does), gathered once: an item found by two pieces is
     * returned once, in the order first found. `budget` bounds each piece.
     */
    raycastSteps(
        rayOrigin: Vector3, rayDirection: Vector3,
        pieces: readonly {
            /** Where the piece starts, as a distance along the ray. */ near: number;
            /** Where the piece ends, as a distance along the ray. */ far: number;
            /** How far either side of the ray the piece reaches, in model units. */ radius: number }[], budget?: RaycastBudget,
    ): SpatialItem[] {
        this.settle();
        this.nextGather();
        const results: SpatialItem[] = [];
        const visited = new Set<string>();
        for (const p of pieces) this.raycastInto(rayOrigin, rayDirection, p.near, p.far, p.radius, budget, results, visited);
        return results;
    }

    private raycastInto(
        rayOrigin: Vector3, rayDirection: Vector3, near: number, far: number, radius: number,
        budget: RaycastBudget | undefined, results: SpatialItem[], visited: Set<string>,
    ): void {
        const grid = {
            cellSize: this._cellSize, cellCount: this.cellCount,
            minCx: this.minCx, minCy: this.minCy, minCz: this.minCz, maxCx: this.maxCx, maxCy: this.maxCy, maxCz: this.maxCz,
        };
        this.lastRaycastStats = walkRay(grid, rayOrigin, rayDirection, near, far, radius, budget, (x, y, z) => {
            const cell = this.findCell(x, y, z);
            if (cell !== NONE) this.collectInto(cell, results, visited);
        });
    }

    /**
     * Give back the columns' spare room, after a bulk build (`fromJSON`, a
     * deferred rebuild): growth leaves up to a third of each column unused.
     * The next insert grows a column again as it needs.
     */
    trim(): void {
        this._edits++;
        const cut = <A extends Int32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>>(a: A, n: number): A =>
            (a.length > Math.max(n, 64) ? a.slice(0, Math.max(n, 64)) : a) as A;
        this.slotKind = cut(this.slotKind, this.slotTop);
        this.slotStamp = cut(this.slotStamp, this.slotTop);
        this.slotMulti = cut(this.slotMulti, this.slotTop);
        this.slotFirst = cut(this.slotFirst, this.slotTop);
        this.slotSameId = cut(this.slotSameId, this.slotTop);
        this.slotHash = cut(this.slotHash, this.slotTop);
        this.cellX = cut(this.cellX, this.cellTop);
        this.cellY = cut(this.cellY, this.cellTop);
        this.cellZ = cut(this.cellZ, this.cellTop);
        this.cellHead = cut(this.cellHead, this.cellTop);
        this.cellTail = cut(this.cellTail, this.cellTop);
        this.cellUnsorted = cut(this.cellUnsorted, this.cellTop);
        this.entrySlot = cut(this.entrySlot, this.entryTop);
        this.entryCell = cut(this.entryCell, this.entryTop);
        this.entryPrev = cut(this.entryPrev, this.entryTop);
        this.entryNext = cut(this.entryNext, this.entryTop);
        this.entryItemNext = cut(this.entryItemNext, this.entryTop);
    }

    /** Take out every item. */ clear() {
        this._edits++;
        this.pendingRebuild = null;
        this.slotItem = [];
        this.freeSlots = [];
        this.slotTop = 0;
        this.idTable = emptyTable(64);
        this.idCount = 0;
        this.cellTable = emptyTable(64);
        this.cellCount = 0;
        this.cellTop = 0;
        this.freeCells = [];
        this.entryTop = 0;
        this.freeEntry = NONE;
        this.slotFirst = new Int32Array(64);
        this.slotSameId = new Int32Array(64);
        this.slotHash = new Int32Array(64);
        this.slotKind = new Uint8Array(64);
        this.slotStamp = new Int32Array(64);
        this.slotMulti = new Uint8Array(64);
        this.cellX = new Int32Array(64);
        this.cellY = new Int32Array(64);
        this.cellZ = new Int32Array(64);
        this.cellHead = new Int32Array(64);
        this.cellTail = new Int32Array(64);
        this.cellUnsorted = new Int32Array(64);
        this.entrySlot = new Int32Array(256);
        this.entryCell = new Int32Array(256);
        this.entryPrev = new Int32Array(256);
        this.entryNext = new Int32Array(256);
        this.entryItemNext = new Int32Array(256);
        this.minCx = this.minCy = this.minCz = Infinity;
        this.maxCx = this.maxCy = this.maxCz = -Infinity;
    }
}
