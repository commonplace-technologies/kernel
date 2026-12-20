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
    const size = new Map<unknown, number>();
    let total = 0;
    for (const r of halfEdges) for (const slot of curveGridSlots(r)) {
        const g = slot.grid;
        uses.set(g, (uses.get(g) ?? 0) + 1);
        if (!size.has(g)) size.set(g, numbersIn(g));
        total += size.get(g)!;
    }
    if (total <= CURVE_GRID_SHARE_NUMBERS) return [];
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
        const surfaces = (c.surfaces as unknown[]).map((x) => {
            const k = typeof x === 'object' && x !== null && 'gridRef' in x ? (x as { gridRef: unknown }).gridRef : undefined;
            return typeof k === 'number' && Number.isInteger(k) && k >= 0 && k < grids.length ? { grid: grids[k] } : x;
        });
        return { ...r, curve: { ...c, surfaces } };
    });
}

