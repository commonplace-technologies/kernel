/**
 * ADR-108 K4 — triangulate a region of a doubly-curved surface's unit
 * domain on a grid of CELLS, both directions.
 *
 * A rail pair is linear in `v`, so the column triangulation
 * (`RuledStripColumnTrim`) holds the chord budget by keeping each
 * triangle inside one `u`-column. A grid kind (tangent developable,
 * bicubic patch, NURBS) is curved both ways, so each triangle must also
 * stay inside one `v`-row. This module:
 *
 *  1. splits every ring at each grid line it crosses, both families
 *     ({@link splitRingAtGrid}; the crossings are the points a face
 *     across the rim must read, so the caller publishes them);
 *  2. triangulates the region by columns (the existing tracer);
 *  3. cuts each column triangle along the `v`-lines it spans. A crossing
 *     on a triangle edge is computed from the edge's two ends in a fixed
 *     order, so the two triangles that share the edge cut it at the same
 *     point; each convex piece is fanned (from a corner when that leaves
 *     no flat triangle, else from its centroid).
 *
 * Every triangle returned lies in one cell and is counter-clockwise in
 * `(u, v)`. Pure `(u, v)` geometry.
 * @internal
 */
import { earcut } from './earcut';
import { TOLERANCES } from './KernelTolerances';
import {
    crossingAtU, isRepairableSliver, samePoint, signedArea, splitCoarseAtRingVertices, UV_SAME_POINT, UV_SLIVER_AREA,
    type UvPoint, type UvTriangle,
} from './RuledStripTrim';
import { triangulateTrimmedByColumn } from './RuledStripColumnTrim';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

/** `p→q` crossing the horizontal line `v = v0`, `v` exact, the rest
 * interpolated from the ends in a fixed order.
 * @internal */
export function crossingAtV(p: UvPoint, q: UvPoint, v0: number): UvPoint {
    const c = crossingAtU([p[1], p[0]], [q[1], q[0]], v0);
    return [c[1], c[0]];
}

/** A coordinate within `eps` of a grid value, put on it. */
function snap(x: number, grid: readonly number[], eps: number = UV_SAME_POINT): number {
    // Grids are short (≤ a few hundred): a linear scan is fine.
    for (const g of grid) if (x !== g && Math.abs(x - g) < eps) return g;
    return x;
}

/** A point within `eps` (default: rounding) of a grid line of either
 * family, put on it. A point read back off the surface by projection
 * passes the projection's accuracy.
 * @internal */
export function snapToGridLines(p: UvPoint, uGrid: readonly number[], vGrid: readonly number[], eps: number = UV_SAME_POINT): UvPoint {
    const u = snap(p[0], uGrid, eps), v = snap(p[1], vGrid, eps);
    return u === p[0] && v === p[1] ? p : [u, v];
}

/**
 * The points to insert strictly inside segment `p→q` where it crosses a
 * grid line of either family, in order from `p`. A `u`-line and a
 * `v`-line crossed at one point give the grid node.
 * @internal
 */
export function gridCrossings(
    p: UvPoint, q: UvPoint, uGrid: readonly number[], vGrid: readonly number[], eps: number = UV_SAME_POINT,
): UvPoint[] {
    type Hit = { t: number; u: number; v: number; uLine: boolean; vLine: boolean };
    const hits: Hit[] = [];
    const du = q[0] - p[0], dv = q[1] - p[1];
    if (du !== 0) {
        const lo = Math.min(p[0], q[0]), hi = Math.max(p[0], q[0]);
        for (const u of uGrid) {
            if (u <= lo || u >= hi) continue;
            const pt = crossingAtU(p, q, u);
            const v = snap(pt[1], vGrid);
            hits.push({ t: (u - p[0]) / du, u, v, uLine: true, vLine: vGrid.includes(v) });
        }
    }
    if (dv !== 0) {
        const lo = Math.min(p[1], q[1]), hi = Math.max(p[1], q[1]);
        for (const v of vGrid) {
            if (v <= lo || v >= hi) continue;
            const pt = crossingAtV(p, q, v);
            const u = snap(pt[0], uGrid);
            hits.push({ t: (v - p[1]) / dv, u, v, uLine: uGrid.includes(u), vLine: true });
        }
    }
    hits.sort((a, b) => a.t - b.t);
    const out: Hit[] = [];
    const near = (a: UvPoint, b: UvPoint) => Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
    for (const h of hits) {
        if (near([h.u, h.v], p) || near([h.u, h.v], q)) continue;
        const last = out[out.length - 1];
        if (last && samePoint([last.u, last.v], [h.u, h.v])) {
            // A u-line and a v-line crossed at one point: the grid node.
            if (h.uLine && !last.uLine) { last.u = h.u; last.uLine = true; }
            if (h.vLine && !last.vLine) { last.v = h.v; last.vLine = true; }
            continue;
        }
        out.push({ ...h });
    }
    return out.map((h) => [h.u, h.v] as UvPoint);
}

/**
 * A closed ring with every grid crossing inserted (the ring's own points
 * snapped onto a grid line they lie within rounding of).
 * @internal
 */
export function splitRingAtGrid(
    ring: readonly UvPoint[], uGrid: readonly number[], vGrid: readonly number[], eps: number = UV_SAME_POINT,
): UvPoint[] {
    const pts = ring.map((p) => snapToGridLines(p, uGrid, vGrid, eps));
    const out: UvPoint[] = [];
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        out.push(p);
        out.push(...gridCrossings(p, q, uGrid, vGrid, eps));
    }
    return out;
}

interface Seg { p: UvPoint; q: UvPoint }

const key = (p: UvPoint): string => `${p[0]},${p[1]}`;

/** Even-odd containment in the union of rings (half-open crossing rule). */
function inRegion(x: number, y: number, rings: readonly (readonly UvPoint[])[]): boolean {
    let inside = false;
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i];
            const [xj, yj] = ring[j];
            if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
    }
    return inside;
}

/**
 * {@link inRegion} for many points, the ring edges bucketed by the rows of
 * a `v` grid their `v`-span meets, so a point is tested against the edges
 * of its row only. The grid is `vGrid` with each crowded row cut into equal
 * bands ({@link bandGrid}): one row of a long trimmed rim can hold tens of
 * thousands of edges (ABC 00068663: 168,389 ring points over 16 rows).
 * Each edge is tested as `inRegion` tests it (same ends, same order, same
 * arithmetic) and the even-odd parity does not depend on the order the
 * edges are met in, so the answer is `inRegion`'s, bit for bit, whatever
 * the bucket grid; a point off the grid's span takes `inRegion`.
 */
function regionTester(rings: readonly (readonly UvPoint[])[], vGrid: readonly number[]): (x: number, y: number) => boolean {
    const grid = bandGrid(rings, vGrid);
    const rows: Array<Array<readonly [UvPoint, UvPoint]>> = grid.slice(1).map(() => []);
    const lo = grid[0], hi = grid[grid.length - 1];
    forEachRowSpan(rings, grid, (a, b, first, last) => {
        for (let r = first; r <= last; r++) rows[r].push([a, b]);
    });
    // A row's crossings of one `y`, sorted, once that `y` is asked again:
    // a cell's bottom, top and center are asked by every cell of the row.
    const seen: Array<Map<number, Float64Array | null>> = rows.map(() => new Map());
    return (x, y) => {
        if (!(y >= lo && y <= hi)) return inRegion(x, y, rings);
        const r = cellOf(grid, y);
        const row = rows[r];
        if (row.length > CROSSINGS_KEPT_FROM) {
            const kept = seen[r].get(y);
            if (kept) return (kept.length - firstAboveIn(kept, x)) % 2 === 1;
            seen[r].set(y, kept === null ? rowCrossings(row, y) : null);
        }
        let inside = false;
        for (const [[xi, yi], [xj, yj]] of row) {
            if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    };
}

/** Edges per bucket {@link bandGrid} aims for. */
const EDGES_PER_BAND = 8;
/** Bucket rows {@link bandGrid} makes at most. */
const MAX_BANDS = 1 << 16;

/**
 * Call `f` with each ring edge that can cross a `y` in the span of `grid`,
 * and the first and last row of `grid` it meets: an edge crosses `y` only
 * when `y0 ≤ y < y1`, so it meets row `r` (`grid[r] ≤ y ≤ grid[r + 1]`)
 * only when `y0 ≤ grid[r + 1]` and `y1 ≥ grid[r]`.
 */
function forEachRowSpan(
    rings: readonly (readonly UvPoint[])[], grid: readonly number[],
    f: (a: UvPoint, b: UvPoint, first: number, last: number) => void,
): void {
    const lo = grid[0], hi = grid[grid.length - 1], n = grid.length - 1;
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
            if (!(y1 > y0) || y1 < lo || y0 > hi) continue;
            const first = y0 <= lo ? 0 : cellOf(grid, y0);
            f(a, b, first, y1 >= hi ? n - 1 : cellOf(grid, y1));
        }
    }
}

/**
 * `vGrid` with each row the rings cross with more than
 * {@link EDGES_PER_BAND} edges cut into equal bands, so a bucket holds
 * about that many; coarser when edges span many bands (a row of long
 * edges gains nothing from bands), never past {@link MAX_BANDS}.
 */
function bandGrid(rings: readonly (readonly UvPoint[])[], vGrid: readonly number[]): readonly number[] {
    const counts = new Array<number>(vGrid.length - 1).fill(0);
    let edges = 0;
    forEachRowSpan(rings, vGrid, (_a, _b, first, last) => { edges++; for (let r = first; r <= last; r++) counts[r]++; });
    for (let per = EDGES_PER_BAND; per <= edges; per *= 4) {
        const grid: number[] = [];
        for (let r = 0; r < counts.length; r++) {
            const g0 = vGrid[r], g1 = vGrid[r + 1];
            const bands = Math.max(1, Math.min(MAX_BANDS, Math.ceil(counts[r] / per)));
            for (let k = 0; k < bands; k++) {
                const y = k === 0 ? g0 : g0 + ((g1 - g0) * k) / bands;
                if (grid.length === 0 || (y > grid[grid.length - 1] && y < g1)) grid.push(y);
            }
        }
        grid.push(vGrid[vGrid.length - 1]);
        if (grid.length === vGrid.length) return vGrid;
        if (grid.length - 1 > MAX_BANDS) continue;
        // Entries the buckets would hold: worth it only while each edge
        // lands in a few.
        let entries = 0;
        forEachRowSpan(rings, grid, (_a, _b, first, last) => { entries += last - first + 1; });
        if (entries <= 4 * edges + grid.length) return grid;
    }
    return vGrid;
}

/** Edges in a row past which a `y` asked twice has its crossings kept. */
const CROSSINGS_KEPT_FROM = 16;

/** The `x` where each edge of `row` crosses `y`, as {@link inRegion} reads it, sorted (a `NaN` left out: it is never right of a point). */
function rowCrossings(row: ReadonlyArray<readonly [UvPoint, UvPoint]>, y: number): Float64Array {
    const xs: number[] = [];
    for (const [[xi, yi], [xj, yj]] of row) {
        if ((yi > y) !== (yj > y)) {
            const c = ((xj - xi) * (y - yi)) / (yj - yi) + xi;
            if (c === c) xs.push(c);
        }
    }
    return Float64Array.from(xs).sort();
}

/** The first index of sorted `xs` whose value exceeds `x` (`x < c`). */
function firstAboveIn(xs: Float64Array, x: number): number {
    let lo = 0, hi = xs.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (x < xs[mid]) hi = mid; else lo = mid + 1;
    }
    return lo;
}

/** Index `k` with `grid[k] ≤ x < grid[k + 1]` (the last cell for `x = 1`). */
function cellOf(grid: readonly number[], x: number): number {
    let lo = 0, hi = grid.length - 2;
    if (x >= grid[hi]) return hi;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (grid[mid] <= x) lo = mid; else hi = mid - 1;
    }
    return lo;
}

/** Loops from directed segments, turning as far left as possible where
 * a point has two ways on. `null` when a loop does not close. */
function traceLoops(segs: readonly Seg[]): UvPoint[][] | null {
    const out = new Map<string, number[]>();
    segs.forEach((s, i) => {
        const k = key(s.p);
        const l = out.get(k);
        if (l) l.push(i); else out.set(k, [i]);
    });
    const used = new Array<boolean>(segs.length).fill(false);
    const loops: UvPoint[][] = [];
    for (let start = 0; start < segs.length; start++) {
        if (used[start]) continue;
        const loop: UvPoint[] = [];
        let cur = start;
        for (let guard = 0; ; guard++) {
            if (guard > segs.length) return null;
            used[cur] = true;
            const s = segs[cur];
            loop.push(s.p);
            if (key(s.q) === key(segs[start].p)) break;
            const options = (out.get(key(s.q)) ?? []).filter((i) => !used[i]);
            if (options.length === 0) return null;
            let best = options[0];
            if (options.length > 1) {
                const din = [s.q[0] - s.p[0], s.q[1] - s.p[1]];
                let bestTurn = -Infinity;
                for (const i of options) {
                    const o = segs[i];
                    const dout = [o.q[0] - o.p[0], o.q[1] - o.p[1]];
                    const turn = libm.atan2(din[0] * dout[1] - din[1] * dout[0], din[0] * dout[0] + din[1] * dout[1]);
                    if (turn > bestTurn) { bestTurn = turn; best = i; }
                }
            }
            cur = best;
        }
        loops.push(loop);
    }
    return loops;
}

/** Outer loops with their holes, earcut, repaired where an earcut edge
 * runs through a boundary point (`splitCoarseAtRingVertices`). */
function triangulateLoops(loops: readonly UvPoint[][], out: UvTriangle[]): boolean {
    const outers: UvPoint[][] = [], inner: UvPoint[][] = [];
    for (const l of loops) {
        const a = signedArea(l);
        if (Math.abs(a) < UV_SLIVER_AREA) continue;
        (a > 0 ? outers : inner).push(l);
    }
    const holesOf: UvPoint[][][] = outers.map(() => []);
    for (const h of inner) {
        const owner = outers.findIndex((o) => inRegion(h[0][0], h[0][1], [o]));
        if (owner < 0) return false;
        holesOf[owner].push(h);
    }
    for (let oi = 0; oi < outers.length; oi++) {
        const flat: number[] = [], points: UvPoint[] = [];
        for (const p of outers[oi]) { flat.push(p[0], p[1]); points.push(p); }
        const starts: number[] = [];
        for (const h of holesOf[oi]) {
            starts.push(flat.length / 2);
            for (const p of h) { flat.push(p[0], p[1]); points.push(p); }
        }
        const idx = earcut(flat, starts.length > 0 ? starts : undefined, 2);
        const coarse: UvTriangle[] = [];
        for (let i = 0; i < idx.length; i += 3) {
            const t: UvTriangle = { a: points[idx[i]], b: points[idx[i + 1]], c: points[idx[i + 2]] };
            if (isRepairableSliver(t)) continue;
            coarse.push(t);
        }
        for (const t of splitCoarseAtRingVertices(coarse, points)) {
            out.push(signedArea([t.a, t.b, t.c]) >= 0 ? t : { a: t.a, b: t.c, c: t.b });
        }
    }
    return true;
}

/**
 * Triangulate the unit square (or `outer`) minus `holes` so each triangle
 * lies in one cell of the `uGrid × vGrid` lattice, counter-clockwise.
 * Rings must already be split at the grid ({@link splitRingAtGrid}).
 *
 * Cell by cell: the region inside a cell is bounded by the ring segments
 * in it and the pieces of the cell's sides that lie inside the region,
 * each side split at the ring points on it. Two cells that share a side
 * split it at the same points, so the triangulation has no T-junction. A
 * cell the rings do not touch is two triangles (or none).
 * @internal
 */
export function triangulateGridRegion(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    vGrid: readonly number[],
    outer?: readonly UvPoint[],
    collapsedV?: 0 | 1 | readonly (0 | 1)[],
): UvTriangle[] {
    const collapsed: readonly (0 | 1)[] = collapsedV === undefined ? [] : typeof collapsedV === 'number' ? [collapsedV] : collapsedV;
    const outerRing = outer && outer.length >= 3
        ? outer.slice()
        : splitRingAtGrid([[0, 0], [1, 0], [1, 1], [0, 1]], uGrid, vGrid);
    // Domain on the LEFT: outer counter-clockwise, holes clockwise.
    const orient = (r: UvPoint[], ccw: boolean) => ((signedArea(r) > 0) === ccw ? r : r.slice().reverse());
    // A ring must not step by nothing: its segments are chained by their
    // exact end points, so a point repeated within rounding is one point.
    const clean = (r: readonly UvPoint[]): UvPoint[] => {
        const out: UvPoint[] = [];
        for (const p of r) if (!out.length || !samePoint(out[out.length - 1], p)) out.push(p);
        while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
        return out;
    };
    const rings: UvPoint[][] = [orient(clean(outerRing), true), ...holes.map(clean).filter((h) => h.length >= 3).map((h) => orient(h, false))];
    const traced = traceCells(rings, uGrid, vGrid, collapsed);
    if (traced) return traced;
    // A ring segment that crosses a cell line between its points (a rim a
    // fixed neighbor sampled, read beside cell lines its samples do not
    // meet: ABC 00060838) leaves the cells either side of the line open.
    // The rings split at every crossing trace; the column fallback puts
    // the same points there, but cuts every column sliver along each row
    // and fans it, tens of thousands of triangles on a face of a few
    // hundred cells.
    // Each ring point stays as it is (the caller finds its sample by it).
    const split = rings.map((r) => clean(r.flatMap((p, i) => [p, ...gridCrossings(p, r[(i + 1) % r.length], uGrid, vGrid)])));
    if (split.some((r, k) => r.length !== rings[k].length)) {
        const again = traceCells(split, uGrid, vGrid, collapsed);
        if (again) return again;
    }
    // A cell the tracer cannot close: the whole region by columns, each
    // column triangle cut along the rows.
    return columnsThenRows(rings, uGrid, vGrid);
}

/** The first index of `pts` (sorted by coordinate `k`) whose `k` exceeds `x`. */
function firstAbove(pts: readonly UvPoint[], k: 0 | 1, x: number): number {
    let lo = 0, hi = pts.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pts[mid][k] > x) hi = mid; else lo = mid + 1;
    }
    return lo;
}

/** The points of `pts` (sorted by coordinate `k`) with `lo < p[k] < hi`, in its order. */
function strictlyBetween(pts: readonly UvPoint[], k: 0 | 1, lo: number, hi: number): UvPoint[] {
    const out: UvPoint[] = [];
    for (let i = firstAbove(pts, k, lo); i < pts.length && pts[i][k] < hi; i++) out.push(pts[i]);
    return out;
}

/** Does `pts` (sorted by coordinate `k`) hold a point with `lo < p[k] < hi`? */
function anyBetween(pts: readonly UvPoint[], k: 0 | 1, lo: number, hi: number): boolean {
    const i = firstAbove(pts, k, lo);
    return i < pts.length && pts[i][k] < hi;
}

/**
 * {@link triangulateGridRegion}'s cell pass over prepared rings (outer
 * counter-clockwise, holes clockwise); `null` when a cell does not close.
 */
function traceCells(
    rings: readonly UvPoint[][],
    uGrid: readonly number[],
    vGrid: readonly number[],
    collapsed: readonly (0 | 1)[],
): UvTriangle[] | null {
    const nu = uGrid.length - 1, nv = vGrid.length - 1;
    // Ring segments, by cell (a segment along a grid line goes to the cell
    // on its left, the region's side); and the ring points on each line.
    const cellSegs = new Map<number, Seg[]>();
    const ringSegKeys = new Set<string>();
    const onU = new Map<number, UvPoint[]>(), onV = new Map<number, UvPoint[]>();
    const uIndex = new Map(uGrid.map((u, i) => [u, i]));
    const vIndex = new Map(vGrid.map((v, i) => [v, i]));
    for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
            const p = ring[i], q = ring[(i + 1) % ring.length];
            if (samePoint(p, q)) continue;
            ringSegKeys.add(`${key(p)}>${key(q)}`);
            const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
            // Nudge toward the left normal so a segment ON a line lands in
            // the region-side cell.
            const dx = q[0] - p[0], dy = q[1] - p[1];
            const len = hypot2(dx, dy);
            const e = TOLERANCES.railSurfaceParam;
            const cx = cellOf(uGrid, Math.min(1, Math.max(0, mx - (dy / len) * e)));
            const cy = cellOf(vGrid, Math.min(1, Math.max(0, my + (dx / len) * e)));
            const c = cy * nu + cx;
            const l = cellSegs.get(c);
            if (l) l.push({ p, q }); else cellSegs.set(c, [{ p, q }]);
            for (const w of [p]) {
                const iu = uIndex.get(w[0]);
                if (iu !== undefined) { const a = onU.get(iu) ?? []; a.push(w); onU.set(iu, a); }
                const iv = vIndex.get(w[1]);
                if (iv !== undefined) { const a = onV.get(iv) ?? []; a.push(w); onV.set(iv, a); }
            }
        }
    }

    // Each line's points along it (stable: equal ones keep ring order), so
    // a cell side reads its own stretch by bisection, not the whole line.
    for (const a of onU.values()) a.sort((x, y) => x[1] - y[1]);
    for (const a of onV.values()) a.sort((x, y) => x[0] - y[0]);
    const inside = regionTester(rings, vGrid);
    const out: UvTriangle[] = [];
    for (let j = 0; j < nv; j++) {
        const v0 = vGrid[j], v1 = vGrid[j + 1];
        for (let i = 0; i < nu; i++) {
            const u0 = uGrid[i], u1 = uGrid[i + 1];
            const segs = (cellSegs.get(j * nu + i) ?? []).slice();
            // The cell's sides, counter-clockwise, split at the ring points on them.
            const side = (a: UvPoint, b: UvPoint, pts: UvPoint[]): void => {
                const along = b[0] !== a[0] ? 0 : 1;
                const lo = Math.min(a[along], b[along]), hi = Math.max(a[along], b[along]);
                const mids = strictlyBetween(pts, along, lo, hi);
                mids.sort((x, y) => (b[along] > a[along] ? x[along] - y[along] : y[along] - x[along]));
                const chain = [a, ...mids, b];
                for (let k = 0; k + 1 < chain.length; k++) {
                    const p = chain[k], q = chain[k + 1];
                    if (samePoint(p, q)) continue;
                    // Already a ring segment (either way): not a side piece.
                    if (ringSegKeys.has(`${key(p)}>${key(q)}`) || ringSegKeys.has(`${key(q)}>${key(p)}`)) continue;
                    if (!inside((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)) continue;
                    segs.push({ p, q });
                }
            };
            const lineU = (k: number) => onU.get(k) ?? [], lineV = (k: number) => onV.get(k) ?? [];
            const touched = segs.length > 0
                || anyBetween(lineV(j), 0, u0, u1) || anyBetween(lineV(j + 1), 0, u0, u1)
                || anyBetween(lineU(i), 1, v0, v1) || anyBetween(lineU(i + 1), 1, v0, v1);
            if (!touched) {
                if (!inside((u0 + u1) / 2, (v0 + v1) / 2)) continue;
                out.push({ a: [u0, v0], b: [u1, v0], c: [u1, v1] });
                out.push({ a: [u0, v0], b: [u1, v1], c: [u0, v1] });
                continue;
            }
            side([u0, v0], [u1, v0], lineV(j));
            side([u1, v0], [u1, v1], lineU(i + 1));
            side([u1, v1], [u0, v1], lineV(j + 1));
            side([u0, v1], [u0, v0], lineU(i));
            const traced = traceLoops(segs);
            // The pole beside this row (a one-row domain with two poles has none it can cut).
            const poles = collapsed.filter((c) => (c === 0 ? j === 0 : j === nv - 1));
            const loops = traced && poles.length === 1 && traced.length === 1 ? cutPoleEar(traced[0], poles[0], out) : traced;
            if (!loops || !triangulateLoops(loops, out)) return null;
        }
    }
    return out;
}

/**
 * ADR-028 R4 slice 3 — a cell beside a collapsed side (a revolved cap's
 * pole, every point of `v = collapsedV` one point of space). A triangle
 * from the pole to two points of one domain side (one meridian) is a
 * sliver folded over that meridian; so the pole is joined only to the
 * two loop points either side of it, in one triangle, and the rest of
 * the loop is triangulated without it. Returns the rest; the loop as it
 * is when it does not run along the collapsed side once.
 */
function cutPoleEar(loop: readonly UvPoint[], collapsedV: 0 | 1, out: UvTriangle[]): UvPoint[][] {
    const n = loop.length;
    const on = loop.map((p) => p[1] === collapsedV);
    const runs = on.filter((x, i) => x && !on[(i + n - 1) % n]).length;
    if (runs !== 1 || on.every((x) => x)) return [loop.slice()];
    let first = on.findIndex((x, i) => x && !on[(i + n - 1) % n]);
    const rest: UvPoint[] = [];
    let k = first;
    while (on[k]) k = (k + 1) % n;
    for (; !on[k]; k = (k + 1) % n) rest.push(loop[k]);
    if (rest.length < 3) return [loop.slice()];
    const after = rest[0], before = rest[rest.length - 1];
    // The pole's own point: the run point that makes the ear widest.
    let best: UvTriangle | null = null, bestArea = 0;
    for (; on[first]; first = (first + 1) % n) {
        const t: UvTriangle = { a: before, b: loop[first], c: after };
        const a = signedArea([t.a, t.b, t.c]);
        if (a > bestArea) { bestArea = a; best = t; }
    }
    if (!best) return [loop.slice()];
    out.push(best);
    return [rest];
}

/**
 * The part of a counter-clockwise triangle with `v` in `[lo, hi]`. Every
 * crossing is read off the triangle's ORIGINAL edge, so the strips either
 * side of a line, and the triangle across the edge, land on one point.
 */
function clipToRow(tri: readonly UvPoint[], lo: number, hi: number): UvPoint[] {
    const out: UvPoint[] = [];
    for (let i = 0; i < 3; i++) {
        const p = tri[i], q = tri[(i + 1) % 3];
        if (p[1] >= lo && p[1] <= hi) out.push(p);
        const cs: Array<{ t: number; pt: UvPoint }> = [];
        for (const line of [lo, hi]) {
            if ((p[1] - line) * (q[1] - line) < 0) cs.push({ t: (line - p[1]) / (q[1] - p[1]), pt: crossingAtV(p, q, line) });
        }
        cs.sort((a, b) => a.t - b.t);
        for (const c of cs) out.push(c.pt);
    }
    const clean: UvPoint[] = [];
    for (const p of out) if (!clean.length || !samePoint(clean[clean.length - 1], p)) clean.push(p);
    while (clean.length > 1 && samePoint(clean[0], clean[clean.length - 1])) clean.pop();
    return clean;
}

/** A convex counter-clockwise polygon fanned from its centroid (no flat triangle). */
function fanFromCentroid(poly: readonly UvPoint[], out: UvTriangle[]): void {
    if (poly.length < 3) return;
    if (poly.length === 3) {
        if (signedArea(poly) > 0) out.push({ a: poly[0], b: poly[1], c: poly[2] });
        return;
    }
    let cx = 0, cy = 0;
    for (const p of poly) { cx += p[0]; cy += p[1]; }
    const c: UvPoint = [cx / poly.length, cy / poly.length];
    for (let i = 0; i < poly.length; i++) {
        const t = { a: c, b: poly[i], c: poly[(i + 1) % poly.length] };
        if (signedArea([t.a, t.b, t.c]) > 0) out.push(t);
    }
}

/**
 * The fallback when a cell cannot be traced: the column triangulation,
 * each triangle cut along the rows it spans. Every triangle still lies in
 * one cell; more of them than the cell tracer makes.
 */
function columnsThenRows(rings: readonly UvPoint[][], uGrid: readonly number[], vGrid: readonly number[]): UvTriangle[] {
    const [outer, ...holes] = rings;
    const out: UvTriangle[] = [];
    for (const t0 of triangulateTrimmedByColumn(holes as UvPoint[][], uGrid, outer)) {
        const tri: UvPoint[] = signedArea([t0.a, t0.b, t0.c]) >= 0 ? [t0.a, t0.b, t0.c] : [t0.a, t0.c, t0.b];
        const lo = Math.min(tri[0][1], tri[1][1], tri[2][1]), hi = Math.max(tri[0][1], tri[1][1], tri[2][1]);
        let start = lo;
        for (const v of [...vGrid.filter((x) => x > lo && x < hi), hi]) {
            fanFromCentroid(clipToRow(tri, start, v), out);
            start = v;
        }
    }
    return out;
}

/** An even grid `0, 1/n, …, 1` (exact ends).
 * @internal */
export function evenGrid(cells: number): number[] {
    const out: number[] = [];
    for (let i = 0; i <= cells; i++) out.push(i === cells ? 1 : i / cells);
    return out;
}

/**
 * Merge extra lines into a grid (sorted, de-duplicated within rounding;
 * the grid's own values win).
 * @internal
 */
export function mergeGridLines(grid: readonly number[], extra: readonly number[]): number[] {
    const all = [...grid];
    for (const x of extra) {
        if (!(x > 0 && x < 1)) continue;
        if (all.some((g) => Math.abs(g - x) < UV_SAME_POINT)) continue;
        all.push(x);
    }
    return all.sort((a, b) => a - b);
}
