/**
 * Plan 080 A3: a uniform hash grid over the bounding boxes of an
 * arrangement's vertices or straight fragments, so a weld, a T-junction
 * scan or a crossing scan reads the few items near a point or segment
 * instead of every item (an adoption of a plane with n edges was O(n²);
 * see the plan's A0 measurements).
 *
 * The grid only narrows: {@link candidates} returns every id whose box
 * may overlap the query box (possibly more), in ascending id order, which
 * is the order the arrangement's `Map`s iterate in (ids are issued
 * increasing and never reused). Callers keep their exact tests, so the
 * same items pass them in the same order and the arrangement is
 * bit-for-bit the one the full scan builds.
 *
 * Deletion is lazy: a dead id stays in its buckets until the next
 * rebuild, and the caller filters ids that are no longer live. The owner
 * rebuilds ({@link rebuild}) when the live count has doubled or the dead
 * entries outnumber the live ones, choosing the cell size from the
 * extent and count then.
 *
 * @internal
 */

/** An axis-aligned box. */
export interface GridBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

/**
 * Below this many items the owner scans everything: a grid would not pay.
 * @internal
 */
export const GRID_MIN_ITEMS = 64;

/**
 * A query touching more cells than this many times the number of
 * non-empty buckets reads every bucket instead of walking the range.
 */
const MAX_RANGE_FACTOR = 1;

/** @internal */
export class IdGrid {
    private cell = 0;
    private readonly buckets = new Map<string, number[]>();
    /** Ids whose box is not finite: always candidates. */
    private readonly always = new Set<number>();
    private entries = 0;
    private built = false;
    /** Live count at the last rebuild. */
    builtFor = 0;

    /** Whether the grid holds an index (else the owner scans). */
    get active(): boolean {
        return this.built;
    }

    /** Bucket entries, dead ones included. */
    get entryCount(): number {
        return this.entries;
    }

    /** Drop everything and index `items` with a cell size suited to `extent` and their count. */
    rebuild(items: Iterable<readonly [number, GridBox]>, extent: GridBox, count: number): void {
        this.buckets.clear();
        this.always.clear();
        this.entries = 0;
        const w = extent.maxX - extent.minX;
        const h = extent.maxY - extent.minY;
        const span = Math.max(w, h);
        this.cell = Number.isFinite(span) && span > 0 ? span / Math.max(1, Math.sqrt(count)) : 1;
        this.built = true;
        this.builtFor = count;
        for (const [id, box] of items) this.add(id, box);
    }

    /** Index `id` under `box` (no-op until the first rebuild). */
    add(id: number, box: GridBox): void {
        if (!this.built) return;
        if (!(Number.isFinite(box.minX) && Number.isFinite(box.minY) && Number.isFinite(box.maxX) && Number.isFinite(box.maxY))) {
            this.always.add(id);
            return;
        }
        const x0 = Math.floor(box.minX / this.cell);
        const x1 = Math.floor(box.maxX / this.cell);
        const y0 = Math.floor(box.minY / this.cell);
        const y1 = Math.floor(box.maxY / this.cell);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > Math.max(16, this.buckets.size)) {
            // A box over most of the grid: cheaper as an always-candidate.
            this.always.add(id);
            return;
        }
        for (let ix = x0; ix <= x1; ix++) {
            for (let iy = y0; iy <= y1; iy++) {
                const key = `${ix},${iy}`;
                const b = this.buckets.get(key);
                if (b) b.push(id); else this.buckets.set(key, [id]);
                this.entries++;
            }
        }
    }

    /**
     * Every id indexed under a box that may overlap `box`, ascending, each
     * once (dead ids included: the caller filters them).
     */
    candidates(box: GridBox): number[] {
        const out = new Set<number>(this.always);
        const x0 = Math.floor(box.minX / this.cell);
        const x1 = Math.floor(box.maxX / this.cell);
        const y0 = Math.floor(box.minY / this.cell);
        const y1 = Math.floor(box.maxY / this.cell);
        const range = (x1 - x0 + 1) * (y1 - y0 + 1);
        if (!Number.isFinite(range) || range > MAX_RANGE_FACTOR * this.buckets.size) {
            for (const b of this.buckets.values()) for (const id of b) out.add(id);
        } else {
            for (let ix = x0; ix <= x1; ix++) {
                for (let iy = y0; iy <= y1; iy++) {
                    const b = this.buckets.get(`${ix},${iy}`);
                    if (b) for (const id of b) out.add(id);
                }
            }
        }
        return [...out].sort((p, q) => p - q);
    }
}
