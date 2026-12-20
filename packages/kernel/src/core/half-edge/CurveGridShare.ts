/**
 * A save's edge-curve surfaces written once (`curveGrids`): see
 * {@link shareCurveGrids}. Kept apart from `HalfEdgeMeshIO.ts`, which
 * writes and reads the records.
 */

/**
 * Past this many numbers in the edge curves' surfaces, written out once
 * per use, a save shares them ({@link shareCurveGrids}). A save below it
 * is written as before, byte for byte.
 */
const CURVE_GRID_SHARE_NUMBERS = 4_000_000;

/** A curve record's surfaces where each holds a grid (`patch-intersection`). */
function curveGridSlots(record: Record<string, unknown>): { grid?: unknown; gridRef?: number }[] {
    const c = record.curve as { type?: string; surfaces?: unknown } | undefined;
    if (c?.type !== 'patch-intersection' || !Array.isArray(c.surfaces)) return [];
    return (c.surfaces as unknown[]).filter((x): x is { grid?: unknown } => typeof x === 'object' && x !== null && 'grid' in x);
}

/**
 * The surfaces a save would write once for every edge between two of
 * them, written once instead: each edge's `patch-intersection` curve
 * carries both surfaces by value (in memory, one shared object), and a
 * part read from STEP with large B-spline faces writes them thousands of
 * times over (ABC 0007 73794: 6,606 half-edges, 4 × 807 nets, 856 MB).
 * Only where the copies come to more than `CURVE_GRID_SHARE_NUMBERS`
 * numbers: each such curve's surface becomes `{ gridRef: k }`, `k` its
 * place in the returned `curveGrids`, and every other save is unchanged.
 * The records are changed in place (each half-edge's curve record is its own).
 * @internal
 */
export function shareCurveGrids(halfEdges: Record<string, unknown>[]): unknown[] {
    const uses = new Map<unknown, number>();
    if (!overShareLimit(halfEdges, uses)) return [];
    const index = new Map<unknown, number>();
    const grids: unknown[] = [];
    for (const r of halfEdges) {
        const c = r.curve as { surfaces: unknown[] };
        if (!curveGridSlots(r).length) continue;
        r.curve = {
            ...c,
            surfaces: c.surfaces.map((x) => {
                if (typeof x !== 'object' || x === null || !('grid' in x) || (uses.get(x.grid) ?? 0) < 2) return x;
                let k = index.get(x.grid);
                if (k === undefined) { k = grids.push(x.grid) - 1; index.set(x.grid, k); }
                return { gridRef: k };
            }),
        };
    }
    return grids;
}

/**
 * Whether `halfEdges` (records with each surface by value) carry more
 * numbers in their edge curves' surfaces than a save writes out per use,
 * so that {@link shareCurveGrids} would share them. Counts each grid's
 * uses into `uses` when given.
 * @internal
 */
export function overShareLimit(halfEdges: readonly Record<string, unknown>[], uses = new Map<unknown, number>()): boolean {
    let total = 0;
    for (const r of halfEdges) for (const slot of curveGridSlots(r)) {
        const g = slot.grid;
        uses.set(g, (uses.get(g) ?? 0) + 1);
        total += gridNumbers(g);
    }
    return total > CURVE_GRID_SHARE_NUMBERS;
}

/**
 * Whether a mesh JSON writes its edge curves' surfaces once, in `curveGrids` ({@link shareCurveGrids}).
 * @internal
 */
export function sharesCurveGrids(data: unknown): boolean {
    return typeof data === 'object' && data !== null && Array.isArray((data as { curveGrids?: unknown }).curveGrids);
}

/**
 * A curve record with each `{ gridRef: k }` surface put back as
 * `{ grid }` from `grids` (a save's `curveGrids`). A `gridRef` with no
 * such grid is left as it is: the load reads it as a degenerate surface,
 * which validator rule 28 reports (a load never throws on one edge).
 * @internal
 */
export function curveWithGrids<C>(curve: C, grids: unknown): C {
    const c = curve as { type?: string; surfaces?: unknown };
    if (c?.type !== 'patch-intersection' || !Array.isArray(c.surfaces)) return curve;
    if (!(c.surfaces as unknown[]).some(isGridRef)) return curve;
    const table = Array.isArray(grids) ? grids : [];
    const surfaces = (c.surfaces as unknown[]).map((x) => {
        if (!isGridRef(x)) return x;
        const k = x.gridRef;
        return typeof k === 'number' && Number.isInteger(k) && k >= 0 && k < table.length ? { grid: table[k] } : x;
    });
    return { ...c, surfaces } as C;
}

function isGridRef(x: unknown): x is { gridRef: unknown } {
    return typeof x === 'object' && x !== null && 'gridRef' in x;
}

/** Each grid's count of numbers, kept: a shared grid is never changed (`sharedGridJSON`). */
const NUMBERS = new WeakMap<object, number>();

function gridNumbers(g: unknown): number {
    if (typeof g !== 'object' || g === null) return numbersIn(g);
    let n = NUMBERS.get(g);
    if (n === undefined) { n = numbersIn(g); NUMBERS.set(g, n); }
    return n;
}

/** How many numbers a JSON value holds. */
function numbersIn(v: unknown): number {
    if (typeof v === 'number') return 1;
    if (Array.isArray(v)) { let n = 0; for (const x of v) n += numbersIn(x); return n; }
    if (typeof v === 'object' && v !== null) { let n = 0; for (const x of Object.values(v)) n += numbersIn(x); return n; }
    return 0;
}

/**
 * `data` (a {@link meshToJSON} payload) with its shared edge-curve
 * surfaces put back on each curve and no `curveGrids`: for code that
 * joins the half-edge records of two payloads, whose `gridRef`s would
 * otherwise name the wrong table.
 * @internal
 */
export function withCurveGridsInPlace<T extends { halfEdges: unknown[] }>(data: T): T {
    if (!Array.isArray((data as { curveGrids?: unknown }).curveGrids)) return data;
    const { curveGrids: _shared, ...rest } = data as T & { curveGrids?: unknown };
    return { ...rest, halfEdges: unshareCurveGrids(data as unknown as { halfEdges: Record<string, unknown>[]; curveGrids?: unknown }) } as unknown as T;
}

/**
 * A save's half-edge records with each `{ gridRef: k }` put back as `{ grid }` from its `curveGrids` (one object per grid, shared).
 * @internal
 */
export function unshareCurveGrids(data: { halfEdges: Record<string, unknown>[]; curveGrids?: unknown }): Record<string, unknown>[] {
    const grids = data.curveGrids;
    if (!Array.isArray(grids)) return data.halfEdges;
    return data.halfEdges.map((r) => {
        const c = r.curve as { type?: string; surfaces?: unknown } | undefined;
        if (c?.type !== 'patch-intersection' || !Array.isArray(c.surfaces)) return r;
        return { ...r, curve: curveWithGrids(c, grids) };
    });
}

