/**
 * How finely the compose converter must grid a rail-pair face to hold
 * the chord budget when the face does not unroll.
 *
 * A rail-pair face is `S(u, v) = (1 − v)·A(u) + v·B(u)`. It is straight
 * along every ruling (`S_vv = 0`), so a grid cell `Δu × Δv` cut into two
 * triangles leaves the surface by at most
 *
 *     |S_uu·n̂|·Δu² / 8  +  |S_uv·n̂|·Δu·Δv / 4.
 *
 * The first term is the rails' own sagitta, which the rails' adaptive
 * sample count already holds. The second is the TWIST: `S_uv = B' − A'`,
 * and on a developable wall (a cylinder, a cone, a flat quad, any torsal
 * wall) it lies in the tangent plane, so its normal part is zero and one
 * cell per column in `v` is exact. On a wall that does not unroll (a
 * twisted quad, a hyperbolic paraboloid, a band between tilted circles)
 * it is not, and a grid sized by the rails alone sags by it: a twisted
 * quad with straight rails was gridded `8 × 8` whatever its twist.
 *
 * {@link planRuledGrid} reads both terms off the rail samples the
 * converter already has (central differences, no evaluator), and when
 * the twist matters sizes the square grid so the whole bound holds, and
 * chooses the rows a TRIMMED triangulation of the face must split its
 * columns at. The viewport's strip (`tessellateRuledFace`) takes the same
 * plan; the BSP gateway, whose columns are fixed by the Boolean's own
 * rail density, takes only rows ({@link planRuledRows}). It rides the
 * lazy chunks with `./RuledStripColumnTrim.ts`, which registers it.
 *
 * @see ./RuledStripTrim.ts — `RuledGridPlan`, the registry.
 * @see ../half-edge/MeshGLConverter.ts — the compose converter.
 * @see ../half-edge/RuledSurface.ts — the viewport strip.
 * @see ../bsp/TessellationGateway.ts — the BSP gateway.
 */

import type { GridFace, RuledGridPlan } from './RuledStripTrim';
import { hypot3 } from './hypot';

type P = { x: number; y: number; z: number };

/**
 * The largest grid the planner asks for (samples per side). A twisted
 * quad 100 m across with a 50 m twist needs about this many to hold a
 * 5 mm budget; past it the budget is not held, and the grid is the cap.
 * @internal
 */
const MAX_TWIST_GRID = 256;

/**
 * Fraction of the budget a single row of triangles per column may spend
 * on the twist before the trimmed triangulation splits its columns in
 * `v`. Developable walls measure zero (up to rounding), so they never
 * reach it and keep the column triangulation byte for byte.
 */
const SINGLE_ROW_TWIST_SHARE = 0.25;

/** `v` values the bound is probed at in each column. */
const PROBE_V = [0, 0.25, 0.5, 0.75, 1] as const;

/**
 * The grid plan for a rail-pair face from its rail samples.
 *
 * @param a Rail A's samples, uniform in `u`, `n0 = a.length` of them.
 * @param b Rail B's samples PAIRED with `a` (`b[i]` at the other end of
 *        the ruling through `a[i]`), the same count.
 * @param deviation The chord budget (world units).
 * @returns `{ N: n0, vRows: null }` when the twist does not matter;
 *          otherwise the square grid count `N ≥ n0` that holds the
 *          budget and the grid-line indices of the rows.
 * @internal
 */
export function planRuledGrid(a: readonly P[], b: readonly P[], deviation: number, trimmed = false): RuledGridPlan {
    const n0 = a.length;
    const plain: RuledGridPlan = { N: n0, vRows: null };
    const m = measureTwist(a, b, deviation);
    if (!m) return plain;
    const { U, T } = m;
    // The square grid that holds the budget in every cell.
    const need = Math.min(Math.max(n0, 1 + Math.ceil(Math.sqrt((U + T) / deviation))), MAX_TWIST_GRID);
    const aspect = m.aspect;
    const rowsFor = (n: number) => rowLines(n, U, T, deviation, aspect);
    if (!trimmed) return { N: need, vRows: rowsFor(need), rowsFor };
    // A trimmed face is triangulated in cells, not as the full grid, so it
    // takes the count that needs the fewest: where the rails' sagitta uses
    // most of the budget (a band between circles), narrower columns leave
    // the twist room for taller rows.
    let N = need;
    let best = (need - 1) * (rowsFor(need).length - 1);
    for (let n = need + 1; n <= Math.min(4 * need, MAX_TWIST_GRID); n++) {
        const cells = (n - 1) * (rowsFor(n).length - 1);
        if (cells < best) { best = cells; N = n; }
    }
    return { N, vRows: rowsFor(N), rowsFor };
}

/**
 * The rows a rail-pair face needs at the columns it ALREADY has: the BSP
 * gateway's strip, whose columns are fixed by the Boolean's own rail
 * density (shared with every face across a rail) and capped. Grid-line
 * indices into `0 … a.length − 1` (first `0`, last `a.length − 1`), as
 * few as hold the TWIST term `|S_uv·n̂|·Δu·Δv / 4` to `deviation`, at
 * most every line; `null` when one row per column holds it (every
 * developable wall).
 *
 * Two differences from {@link planRuledGrid}, both for the Boolean's
 * cost. The rails' own sagitta is left to the columns, which hold it as
 * well as the density cap lets them (on a band between circles the
 * capped columns already spend more than the render deviation on it, so
 * subtracting it first would ask for every line). And cells may be taller
 * than they are wide: the bound holds in each, but the two triangles of a
 * tall twisted cell tilt apart, which costs area (a fraction of a percent
 * on the hypar), not distance; the aspect limit that buys it back would
 * multiply the polygons the Boolean classifies by the rows it adds.
 * @internal
 */
export function planRuledRows(a: readonly P[], b: readonly P[], deviation: number): number[] | null {
    const m = measureTwist(a, b, deviation);
    if (!m) return null;
    return rowLines(a.length, 0, m.T, deviation, Infinity);
}

/**
 * The rows of a strip with rails sampled `a`, `b` at its own columns, as
 * {@link planRuledGrid} holds them: the rails' sagitta and the twist
 * share `deviation`, and no cell is taller than it is wide, so the two
 * triangles of a twisted cell do not tilt apart (the area a tall cell
 * costs on the hypar, {@link planRuledRows}). `null` when one row per
 * column holds it.
 * @internal
 */
export function planHeldRows(a: readonly P[], b: readonly P[], deviation: number): number[] | null {
    const m = measureTwist(a, b, deviation);
    if (!m) return null;
    return rowLines(a.length, m.U, m.T, deviation, m.aspect);
}

/**
 * The column count of the square grid that holds `deviation` in every
 * cell of the strip with rails sampled `a`, `b` ({@link planRuledGrid}'s
 * `N`, before a trimmed face's search); `a.length` when one row per column
 * holds it.
 * @internal
 */
export function heldGridColumns(a: readonly P[], b: readonly P[], deviation: number): number {
    const m = measureTwist(a, b, deviation);
    if (!m) return a.length;
    return Math.min(Math.max(a.length, 1 + Math.ceil(Math.sqrt((m.U + m.T) / deviation))), MAX_TWIST_GRID);
}

/**
 * `U = max |S_uu·n̂| / 8` and `T = max |S_uv·n̂| / 4` per unit parameter,
 * read off the rail samples, and the narrowest column over the longest
 * ruling; `null` when one row per column holds `deviation` (or the input
 * cannot be measured).
 */
function measureTwist(
    a: readonly P[], b: readonly P[], deviation: number,
): { U: number; T: number; aspect: number } | null {
    const n0 = a.length;
    if (n0 < 2 || b.length !== n0 || !(deviation > 0)) return null;
    const c = n0 - 1;
    // Per unit `u`: U = max |S_uu·n̂| / 8, T = max |S_uv·n̂| / 4.
    let U = 0;
    let T = 0;
    // The narrowest column against the longest ruling, per unit `u` and
    // `v`: how many grid steps tall a row may be and still be no taller
    // than it is wide.
    let suMin = Infinity;
    let svMax = 0;
    const second = (s: readonly P[], i: number): P | null => {
        if (i <= 0 || i >= c) return null;
        return {
            x: (s[i + 1].x - 2 * s[i].x + s[i - 1].x) * c * c,
            y: (s[i + 1].y - 2 * s[i].y + s[i - 1].y) * c * c,
            z: (s[i + 1].z - 2 * s[i].z + s[i - 1].z) * c * c,
        };
    };
    const columnSecond = (s: readonly P[], i: number): P => {
        const l = second(s, i);
        const r = second(s, i + 1);
        if (l && r) return { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2, z: (l.z + r.z) / 2 };
        return l ?? r ?? { x: 0, y: 0, z: 0 };
    };
    for (let i = 0; i < c; i++) {
        const dA = sub(a[i + 1], a[i]);
        const dB = sub(b[i + 1], b[i]);
        const twist = scale(sub(dB, dA), c);
        const sv = sub(mid(b[i], b[i + 1]), mid(a[i], a[i + 1]));
        svMax = Math.max(svMax, hypot3(sv.x, sv.y, sv.z));
        const aa = columnSecond(a, i);
        const bb = columnSecond(b, i);
        for (const v of PROBE_V) {
            const su = scale(lerp(dA, dB, v), c);
            suMin = Math.min(suMin, hypot3(su.x, su.y, su.z));
            const n = cross(su, sv);
            const len = hypot3(n.x, n.y, n.z);
            if (!(len > 0)) continue;
            const suu = lerp(aa, bb, v);
            U = Math.max(U, Math.abs(dot(suu, n)) / len / 8);
            T = Math.max(T, Math.abs(dot(twist, n)) / len / 4);
        }
    }
    if (!Number.isFinite(U) || !Number.isFinite(T)) return null;
    // One row per column holds the budget: nothing to do.
    if (T / c <= SINGLE_ROW_TWIST_SHARE * deviation) return null;
    const aspect = svMax > 0 && Number.isFinite(suMin) ? suMin / svMax : 1;
    return { U, T, aspect };
}

/**
 * Grid-line indices of the rows of an `n × n` grid that hold the budget:
 * every `step` lines, `U·Δ² + T·Δ·(step·Δ) ≤ deviation` with `Δ = 1/(n − 1)`,
 * in no more cells than the {@link MAX_TWIST_GRID} square grid
 * (every line when the rails leave the twist no room).
 *
 * A row is also no taller (in space) than its column is wide: `step` grid
 * steps of a ruling at most `aspect` (narrowest column over longest
 * ruling, per unit parameter). The budget bounds how far a cell's two
 * triangles leave the surface, not how far they TILT; on a twisted cell
 * the one across the diagonal tilts with the cell's height and the other
 * with its width, so a cell about as tall as it is wide keeps the soup's
 * area (a hypar cell twice as tall as wide puts a disc 0.8 % over it).
 */
function rowLines(n: number, U: number, T: number, deviation: number, aspect: number): number[] {
    const d = 1 / (n - 1);
    const room = Math.min((deviation - U * d * d) / (T * d * d), aspect);
    // No more cells than the capped square grid holds: past it a strip's
    // columns (its rails' own count, which this does not cap) times its
    // rows grows as the square of its rails' samples.
    const fewest = Math.ceil(((n - 1) * (n - 1)) / ((MAX_TWIST_GRID - 1) * (MAX_TWIST_GRID - 1)));
    const step = Math.min(n - 1, Math.max(1, fewest, Math.floor(room)));
    const rows: number[] = [];
    for (let j = 0; j < n - 1; j += step) rows.push(j);
    rows.push(n - 1);
    return rows;
}

function sub(p: P, q: P): P {
    return { x: p.x - q.x, y: p.y - q.y, z: p.z - q.z };
}
function scale(p: P, k: number): P {
    return { x: p.x * k, y: p.y * k, z: p.z * k };
}
function mid(p: P, q: P): P {
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 };
}
function lerp(p: P, q: P, t: number): P {
    return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t };
}
function cross(p: P, q: P): P {
    return { x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x };
}
function dot(p: P, q: P): number {
    return p.x * q.x + p.y * q.y + p.z * q.z;
}

/**
 * `RuledStripTrim.GridHarmonizer`: union the gridded faces by shared
 * edges; in each group holding a twisted face (one with rows), every face
 * takes the group's largest count, a twisted one with its rows re-derived
 * at that count.
 * @internal
 */
export function harmonizeGridCounts(faces: GridFace[]): void {
    if (!faces.some((f) => f.vRows)) return;
    const parent = new Map<string, string>();
    const find = (x: string): string => {
        let r = x;
        while (parent.get(r) !== r) r = parent.get(r)!;
        parent.set(x, r);
        return r;
    };
    for (const f of faces) parent.set(f.id, f.id);
    for (const f of faces) {
        for (const he of f.loopHEs) {
            const o = he.twin?.face?.id;
            if (o && o !== f.id && parent.has(o)) parent.set(find(f.id), find(o));
        }
    }
    const best = new Map<string, number>();
    const twisted = new Set<string>();
    for (const f of faces) {
        const root = find(f.id);
        best.set(root, Math.max(best.get(root) ?? 0, f.N));
        if (f.vRows) twisted.add(root);
    }
    for (const f of faces) {
        const root = find(f.id);
        const N = best.get(root)!;
        if (!twisted.has(root) || N === f.N) continue;
        f.N = N;
        if (f.vRows) f.vRows = f.rowsFor ? f.rowsFor(N) : Array.from({ length: N }, (_, j) => j);
    }
}
