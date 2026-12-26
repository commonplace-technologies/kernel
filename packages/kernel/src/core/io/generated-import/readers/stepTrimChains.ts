/**
 * Trim chains on a face's `(u, v)` for the STEP B-rep reader
 * (`stepBrep.ts`): the point of a surface nearest a point, the surface's
 * image of a chain against its edge, and chains and loops run the other
 * way.
 */
import { bezierPoint, nurbsCurveDomain, nurbsCurvePoint, nurbsDomain, nurbsSurfacePointInto, type ImportBezier, type ImportNurbsCurve } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import type { ShellEdgeCurve, ShellTrim } from './brepShell';
import type { TrimChain } from './rhino3dmTrims';
import { vec } from './stepGeometry';
import { APPROXIMATION_REL, UNIT_ZERO } from '../../../math/tolerances/basis';

const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
import { SHELL_CURVE_REFINE, SHELL_CURVE_SEEDS, STEP_CURVE_SAMPLES, STEP_TRIM_SAMPLES, STEP_TRIM_SAMPLES_PER_SPAN, STEP_UV_GAP_REL, STEP_INVERT_DIFF_REL, STEP_INVERT_GRID, STEP_INVERT_REFINE, STEP_INVERT_SEEDS, STEP_INVERT_STEPS, STEP_OFF_SURFACE_PROBES } from '../../../math/tolerances/io';
import { hypot3 } from '../../../math/hypot';

/**
 * The parameter on `c` where `d` (of the curve's point) is least: a
 * sampled search, then a ternary one about each of the few best local
 * minima of the samples, the least kept; where that is more than the
 * curve's approximation, once more at finer samples (a B-spline whose
 * parameter runs unevenly may pass nearest between two samples that both
 * lie far off, ABC 00062010).
 * @internal
 */
export function paramNearest(c: ImportNurbsCurve, d: (x: Vec3) => number): number {
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of c.controls) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
    let best = nearestAmong(c, d, STEP_CURVE_SAMPLES);
    if (best.d > APPROXIMATION_REL * dist(lo, hi)) {
        const fine = nearestAmong(c, d, STEP_CURVE_SAMPLES * SHELL_CURVE_REFINE);
        if (fine.d < best.d) best = fine;
    }
    return best.t;
}

function nearestAmong(c: ImportNurbsCurve, d: (x: Vec3) => number, n: number): { t: number; d: number } {
    const [t0, t1] = nurbsCurveDomain(c);
    const at = (i: number) => t0 + ((t1 - t0) * i) / n;
    const ds: number[] = [];
    for (let i = 0; i <= n; i++) ds.push(d(nurbsCurvePoint(c, at(i))));
    const minima = ds.map((x, i) => ({ x, i })).filter(({ x, i }) => !(ds[i - 1] < x) && !(ds[i + 1] < x)).sort((a, b) => a.x - b.x).slice(0, SHELL_CURVE_SEEDS);
    let best = { t: t0, d: Infinity };
    for (const { i } of minima) {
        let a = Math.max(t0, at(i - 1)), b = Math.min(t1, at(i + 1));
        for (let k = 0; k < 100; k++) {
            const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
            if (d(nurbsCurvePoint(c, m1)) < d(nurbsCurvePoint(c, m2))) b = m2; else a = m1;
        }
        const t = (a + b) / 2, dt = d(nurbsCurvePoint(c, t));
        if (dt < best.d) best = { t, d: dt };
    }
    return best;
}

/**
 * How many steps an edge's trim is sampled in: two for a straight one,
 * else {@link STEP_TRIM_SAMPLES}, or more for a B-spline of many spans, a
 * few per span: a thread's helix winds a cylinder ten times, and a step
 * that turns half way round it or more cannot be told from one back.
 * @internal
 */
export function trimSteps(c: Pick<ShellEdgeCurve, 'isLinear' | 'nurbs'>): number {
    if (c.isLinear()) return 2;
    const spans = c.nurbs ? new Set(c.nurbs.knots).size - 1 : 0;
    return Math.max(STEP_TRIM_SAMPLES, STEP_TRIM_SAMPLES_PER_SPAN * spans);
}

/** `x` brought into `[a, b)` by whole periods `b − a`.
 * @internal
 */
export const wrapInto = (x: number, a: number, b: number): number => a + ((((x - a) % (b - a)) + (b - a)) % (b - a));

/**
 * The `(u, v)` on a NURBS surface nearest `p` (Gauss–Newton from `guess`,
 * or from each of the best few local minima of a coarse grid, the nearest
 * result kept: from the grid's best alone, a point near a domain's end may
 * settle in another basin, mm off where the surface passes within 1e-14,
 * ABC 00061778), and its distance. In a direction the
 * surface closes round (`closed`), a step past the domain's end comes in
 * at the other: clamped there, a point just across the seam from the
 * start is never reached. A caller that needs no distance past `cap` (its
 * result counts only within it) passes it: the finer grids then look only
 * where the surface could come nearer than it.
 * @internal
 */
export function invertOn(s: ImportNurbsSurface, p: Vec3, guess?: [number, number], closed: readonly [boolean, boolean] = [false, false], cap = Infinity): { uv: [number, number]; d: number } {
    if (!INVERSIONS) return invertAnew(s, p, guess, closed, cap);
    const kept = keptFor(INVERSIONS, s);
    const key = `${p[0]},${p[1]},${p[2]},${guess ? `${guess[0]},${guess[1]}` : ''},${+closed[0]}${+closed[1]},${cap}`;
    let r = kept.found.get(key);
    if (!r) kept.found.set(key, (r = invertAnew(kept.surface, p, guess, closed, cap)));
    return { uv: [r.uv[0], r.uv[1]], d: r.d };
}

/**
 * The inversions made while a file is read ({@link withInversions}), by
 * surface: a body whose strict read stops is read again, a face at a time
 * and then whole, each time with the same surfaces and edges, and inverting
 * the same points again was most of a large NURBS part's read (ABC 0007
 * 75507). A surface is known by its numbers, since each read makes its own
 * copy; the first copy seen is the one inverted on (its grids are kept,
 * {@link surfaceGrid}). An inversion depends on nothing else, so a kept one
 * is the one a new one would give.
 */
type KeptInversions = { surface: ImportNurbsSurface; found: Map<string, { uv: [number, number]; d: number }> };
type InversionStore = { byCopy: WeakMap<ImportNurbsSurface, KeptInversions>; byNumbers: Map<string, KeptInversions> };
let INVERSIONS: InversionStore | null = null;

function keptFor(store: InversionStore, s: ImportNurbsSurface): KeptInversions {
    let kept = store.byCopy.get(s);
    if (kept) return kept;
    const numbers = [s.degreeU, s.degreeV, s.countU, s.countV, s.knotsU.join(), s.knotsV.join(), s.controls.map((c) => c.join()).join(';'), s.weights.join()].join('|');
    kept = store.byNumbers.get(numbers);
    if (!kept) store.byNumbers.set(numbers, (kept = { surface: s, found: new Map() }));
    store.byCopy.set(s, kept);
    return kept;
}

/**
 * `read` with every {@link invertOn} it makes kept and given again for the
 * same surface, point and start, until it returns (a file's read).
 * @internal
 */
export function withInversions<T>(read: () => T): T {
    if (INVERSIONS) return read();
    INVERSIONS = { byCopy: new WeakMap(), byNumbers: new Map() };
    try {
        return read();
    } finally {
        INVERSIONS = null;
    }
}

/** {@link invertOn}, worked out. */
function invertAnew(s: ImportNurbsSurface, p: Vec3, guess: [number, number] | undefined, closed: readonly [boolean, boolean], cap: number): { uv: [number, number]; d: number } {
    if (guess) return newtonOn(s, p, guess[0], guess[1], closed);
    const [u0, u1, v0, v1] = nurbsDomain(s);
    let best = fromGrid(s, p, STEP_INVERT_GRID, closed);
    // Missed at that grid (no point of it in the basin it should end in): again at finer ones, twice at most.
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const c of s.controls) { lo = [Math.min(lo[0], c[0]), Math.min(lo[1], c[1]), Math.min(lo[2], c[2])]; hi = [Math.max(hi[0], c[0]), Math.max(hi[1], c[1]), Math.max(hi[2], c[2])]; }
    const near = APPROXIMATION_REL * dist(lo, hi);
    for (let n = STEP_INVERT_GRID * STEP_INVERT_REFINE, k = 0; best.d > near && k < 2; n *= STEP_INVERT_REFINE, k++) {
        const fine = fromGrid(s, p, n, closed, Math.min(best.d, cap));
        if (fine.d < best.d) best = fine;
    }
    // Still missed: the surface runs most of its way in a sliver of its domain (knots crowded at one end, ABC
    // 00074440: the last 3e-4 of `v` in 23 spans), which no even grid reaches. Again at its knots and between them.
    // No larger than the finest even grid.
    const us = spanGrid(s.knotsU, u0, u1), vs = spanGrid(s.knotsV, v0, v1), finest = STEP_INVERT_GRID * STEP_INVERT_REFINE ** 2 + 1;
    if (best.d > near && us.length * vs.length <= finest * finest) {
        const fine = fromGrid(s, p, [us, vs], closed, Math.min(best.d, cap));
        if (fine.d < best.d) best = fine;
    }
    return best;
}

/** A surface's distinct knots in `[t0, t1]` and the middle of each span between them. */
function spanGrid(knots: readonly number[], t0: number, t1: number): number[] {
    const ks = [...new Set(knots.filter((k) => k >= t0 && k <= t1))].sort((a, b) => a - b);
    return ks.flatMap((k, i) => (i ? [(ks[i - 1] + k) / 2, k] : [k]));
}

/**
 * Gauss–Newton from each of the best few local minima of a grid (`N` ×
 * `N` even steps, or the given parameters), the nearest result kept.
 */
function fromGrid(s: ImportNurbsSurface, p: Vec3, grid0: number | readonly [readonly number[], readonly number[]], closed: readonly [boolean, boolean], bound = Infinity): { uv: [number, number]; d: number } {
    const [u0, u1, v0, v1] = nurbsDomain(s);
    const even = (N: number, t0: number, t1: number) => Array.from({ length: N + 1 }, (_, i) => t0 + ((t1 - t0) * i) / N);
    const [us, vs] = typeof grid0 === 'number' ? [even(grid0, u0, u1), even(grid0, v0, v1)] : grid0;
    const NU = us.length - 1, NV = vs.length - 1;
    const grid: number[] = [];
    const at = (a: number, b: number): [number, number] => [us[a], vs[b]];
    const pts = typeof grid0 === 'number' ? surfaceGrid(s, grid0, us, vs) : null;
    // Below a distance already found, only the knot spans whose control net comes nearer than it can hold a nearer
    // point (a NURBS patch lies in the hull of its controls): the grid points of the others are not evaluated.
    const far = Number.isFinite(bound) && !pts ? spanFar(s, p, bound, us, vs) : null;
    for (let a = 0, k = 0; a <= NU; a++) for (let b = 0; b <= NV; b++, k += 3) {
        grid.push(pts ? hypot3(pts[k] - p[0], pts[k + 1] - p[1], pts[k + 2] - p[2])
            : far?.(a, b) ? Infinity : dist(nurbsSurfacePointInto(s, us[a], vs[b], NEWTON_A), p));
    }
    const g = (a: number, b: number) => grid[a * (NV + 1) + b];
    const minima: { a: number; b: number; d: number }[] = [];
    for (let a = 0; a <= NU; a++) for (let b = 0; b <= NV; b++) {
        const d = g(a, b);
        let low = true;
        for (let i = -1; i <= 1 && low; i++) for (let j = -1; j <= 1 && low; j++) {
            const x = a + i, y = b + j;
            if ((i || j) && x >= 0 && x <= NU && y >= 0 && y <= NV && g(x, y) < d) low = false;
        }
        if (low) minima.push({ a, b, d });
    }
    minima.sort((x, y) => x.d - y.d);
    if (minima.length && !Number.isFinite(minima[0].d)) return { uv: at(minima[0].a, minima[0].b), d: Infinity };
    let best: { uv: [number, number]; d: number } | undefined;
    for (const m of minima.slice(0, STEP_INVERT_SEEDS)) {
        if (!Number.isFinite(m.d)) break;
        const r = newtonOn(s, p, ...at(m.a, m.b), closed);
        if (!best || r.d < best.d) best = r;
    }
    return best!;
}

/**
 * A surface's points on an even grid of `n` steps each way, kept for the surface: every point of a face's edges
 * is inverted onto it from the same grid, and evaluating that grid again for each was most of a large NURBS
 * part's read (ABC 0007 75507). Only grids up to {@link STEP_INVERT_GRID} × {@link STEP_INVERT_REFINE} are kept
 * (about 100 KB a surface); a finer one is evaluated each time.
 */
const SURFACE_GRIDS = new WeakMap<ImportNurbsSurface, Map<number, Float64Array>>();
function surfaceGrid(s: ImportNurbsSurface, n: number, us: readonly number[], vs: readonly number[]): Float64Array | null {
    if (n > STEP_INVERT_GRID * STEP_INVERT_REFINE) return null;
    let byN = SURFACE_GRIDS.get(s);
    if (!byN) SURFACE_GRIDS.set(s, (byN = new Map()));
    let g = byN.get(n);
    if (!g) {
        g = new Float64Array(us.length * vs.length * 3);
        for (let a = 0, k = 0; a < us.length; a++) for (let b = 0; b < vs.length; b++, k += 3) {
            const q = nurbsSurfacePointInto(s, us[a], vs[b], NEWTON_A);
            g[k] = q[0]; g[k + 1] = q[1]; g[k + 2] = q[2];
        }
        byN.set(n, g);
    }
    return g;
}

/** Each knot span's control-net box of a surface (`[lo, hi]` × 3 per span, `u` spans outer), kept for the surface. */
const SPAN_BOXES = new WeakMap<ImportNurbsSurface, Float64Array>();
function spanBoxes(s: ImportNurbsSurface): Float64Array {
    let boxes = SPAN_BOXES.get(s);
    if (boxes) return boxes;
    const nu = s.countU - s.degreeU, nv = s.countV - s.degreeV;
    boxes = new Float64Array(nu * nv * 6);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const o = (i * nv + j) * 6;
        boxes.fill(Infinity, o, o + 3); boxes.fill(-Infinity, o + 3, o + 6);
        for (let a = i; a <= i + s.degreeU; a++) for (let b = j; b <= j + s.degreeV; b++) {
            const c = s.controls[a * s.countV + b];
            for (let x = 0; x < 3; x++) { boxes[o + x] = Math.min(boxes[o + x], c[x]); boxes[o + 3 + x] = Math.max(boxes[o + 3 + x], c[x]); }
        }
    }
    SPAN_BOXES.set(s, boxes);
    return boxes;
}

/** The span of `knots` (degree `deg`, `count` controls) that holds `t`, counted from 0. */
function spanOf(knots: readonly number[], deg: number, count: number, t: number): number {
    let lo = deg, hi = count - 1;
    if (t >= knots[hi]) return hi - deg;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (knots[m] <= t) lo = m; else hi = m - 1; }
    return lo - deg;
}

/** Whether the grid point `(us[a], vs[b])` lies in a knot span whose control-net box is `bound` or more from `p`. Null when weights are not all positive (the hull property needs them). */
function spanFar(s: ImportNurbsSurface, p: Vec3, bound: number, us: readonly number[], vs: readonly number[]): ((a: number, b: number) => boolean) | null {
    if (!s.weights.every((w) => w > 0)) return null;
    const boxes = spanBoxes(s), nv = s.countV - s.degreeV;
    const iu = us.map((u) => spanOf(s.knotsU, s.degreeU, s.countU, u)), iv = vs.map((v) => spanOf(s.knotsV, s.degreeV, s.countV, v));
    return (a, b) => {
        const o = (iu[a] * nv + iv[b]) * 6;
        let d2 = 0;
        for (let x = 0; x < 3; x++) { const e = Math.max(boxes[o + x] - p[x], 0, p[x] - boxes[o + 3 + x]); d2 += e * e; }
        return d2 >= bound * bound;
    };
}

/** Gauss–Newton on `s` toward `p` from `(u, v)` ({@link invertOn}). */
function newtonOn(s: ImportNurbsSurface, p: Vec3, u: number, v: number, closed: readonly [boolean, boolean]): { uv: [number, number]; d: number } {
    const [u0, u1, v0, v1] = nurbsDomain(s);
    const hu = (u1 - u0) * STEP_INVERT_DIFF_REL, hv = (v1 - v0) * STEP_INVERT_DIFF_REL;
    const clampU = (x: number) => Math.min(u1, Math.max(u0, x)), clampV = (x: number) => Math.min(v1, Math.max(v0, x));
    let turned = false;
    // The surface reads go into this module's scratch (newtonOn calls
    // nothing that comes back here): the steps of every inversion were a
    // large share of what a STEP read allocates (NIST, 2026-12-09).
    const q = NEWTON_Q, A = NEWTON_A, B = NEWTON_B, su = NEWTON_SU, sv = NEWTON_SV, r = NEWTON_R;
    for (let i = 0; i < STEP_INVERT_STEPS; i++) {
        nurbsSurfacePointInto(s, u, v, q);
        const ua = clampU(u - hu), ub = clampU(u + hu), va = clampV(v - hv), vb = clampV(v + hv);
        nurbsSurfacePointInto(s, ub, v, A); nurbsSurfacePointInto(s, ua, v, B);
        const ku = 1 / (ub - ua);
        su[0] = (A[0] - B[0]) * ku; su[1] = (A[1] - B[1]) * ku; su[2] = (A[2] - B[2]) * ku;
        nurbsSurfacePointInto(s, u, vb, A); nurbsSurfacePointInto(s, u, va, B);
        const kv = 1 / (vb - va);
        sv[0] = (A[0] - B[0]) * kv; sv[1] = (A[1] - B[1]) * kv; sv[2] = (A[2] - B[2]) * kv;
        r[0] = p[0] - q[0]; r[1] = p[1] - q[1]; r[2] = p[2] - q[2];
        const a = dot3(su, su), b = dot3(su, sv), c = dot3(sv, sv);
        const det = a * c - b * b;
        const ru = dot3(su, r), rv = dot3(sv, r);
        // At a pole one direction has no speed: a step along the other alone moves off it.
        // On a `v`-side that is a point, `u`'s speed is rounding: a step by it goes to either end of `u`, and from the
        // wrong one the step off the pole is into the side, where it stays (ABC 00067825).
        const singular = !(Math.abs(det) > UNIT_ZERO * a * c) || ((v <= v0 || v >= v1) && !(a > UNIT_ZERO * c));
        if (singular && !(a > 0) && !(c > 0)) break;
        // On a pole (`u` has no speed) a step along `v` alone leaves `u` where it started, any of the
        // meridians: once, `u` is turned to the meridian a grid step inside that runs nearest `p`.
        if (!turned && !(a > UNIT_ZERO * c) && dot3(r, r) > 0) {
            turned = true;
            const vi = clampV(v + (v - v0 < v1 - v ? 1 : -1) * ((v1 - v0) / STEP_INVERT_GRID));
            let bd = Infinity;
            for (let k = 0; k < STEP_INVERT_GRID; k++) {
                const uu = u0 + ((u1 - u0) * k) / STEP_INVERT_GRID, d = dist(nurbsSurfacePointInto(s, uu, vi, A), p);
                if (d < bd) { bd = d; u = uu; }
            }
            continue;
        }
        let du = singular ? (a > c ? ru / a : 0) : (c * ru - b * rv) / det, dv = singular ? (c >= a ? rv / c : 0) : (a * rv - b * ru) / det;
        // Held at a side the step would leave (`p` a hair past it): the nearest point there is found by a step along the
        // side alone. The whole step, cut at the side, never settles on it (ABC 0007 00072779).
        const outU = !closed[0] && ((u <= u0 && du < 0) || (u >= u1 && du > 0)), outV = !closed[1] && ((v <= v0 && dv < 0) || (v >= v1 && dv > 0));
        if (outU && !outV && c > 0) dv = rv / c;
        else if (outV && !outU && a > 0) du = ru / a;
        const nu = closed[0] ? wrapInto(u + du, u0, u1) : clampU(u + du), nv = closed[1] ? wrapInto(v + dv, v0, v1) : clampV(v + dv);
        const done = Math.abs(du) <= UNIT_ZERO * (u1 - u0) && Math.abs(dv) <= UNIT_ZERO * (v1 - v0)
            || (Math.abs(nu - u) <= UNIT_ZERO * (u1 - u0) && Math.abs(nv - v) <= UNIT_ZERO * (v1 - v0));
        u = nu; v = nv;
        if (done) break;
    }
    return { uv: [u, v], d: dist(nurbsSurfacePointInto(s, u, v, q), p) };
}
const NEWTON_Q = new Float64Array(3), NEWTON_A = new Float64Array(3), NEWTON_B = new Float64Array(3);
const NEWTON_SU = new Float64Array(3), NEWTON_SV = new Float64Array(3), NEWTON_R = new Float64Array(3);
const dot3 = (a: Float64Array, b: Float64Array) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * How far an edge lies off a B-spline face's surface, at most, by
 * inversion: at the fixed probes ({@link STEP_OFF_SURFACE_PROBES}), and,
 * for a B-spline edge, at the middle of each of its own knot spans, where a
 * curve fitted to the face strays most (ABC 00067529: a half ellipse's
 * B-spline 1.7e-6 off its elliptic wall in its last span, 2e-7 at the
 * probes). Each point is inverted from the last one's place; one that
 * would raise the measure past `known` or `cap` is inverted again from the
 * grid, and the nearer kept, so a start on the wrong side of a seam does
 * not inflate it.
 * @internal
 */
export function offSurface(s: ImportNurbsSurface, c: Pick<ShellEdgeCurve, 'domain' | 'pointAt' | 'nurbs'>, cap: number, known: number): number {
    const [d0, d1] = c.domain;
    const at = STEP_OFF_SURFACE_PROBES.map((f) => d0 + (d1 - d0) * f);
    const knots = c.nurbs ? [...new Set(c.nurbs.knots)].filter((k) => k >= d0 && k <= d1) : [];
    for (let i = 0; i + 1 < knots.length; i++) at.push((knots[i] + knots[i + 1]) / 2);
    at.sort((a, b) => a - b);
    let worst = 0, last: [number, number] | undefined;
    for (const t of at) {
        const p = c.pointAt(t) as Vec3;
        let r = invertOn(s, p, last, undefined, cap);
        if (last && r.d > Math.min(cap, Math.max(known, worst))) { const g = invertOn(s, p, undefined, undefined, cap); if (g.d < r.d) r = g; }
        last = r.uv;
        if (r.d <= cap) worst = Math.max(worst, r.d);
    }
    return worst;
}

/**
 * Points of a B-spline edge at the middle and quarters of each span between its knots; none for another edge.
 * @internal
 */
export function spanPoints(c: Pick<ShellEdgeCurve, 'domain' | 'pointAt' | 'nurbs' | 'arc'>): Vec3[] {
    if (!c.nurbs || c.arc) return [];
    const [d0, d1] = c.domain, knots = [...new Set(c.nurbs.knots)].filter((k) => k >= d0 && k <= d1);
    return knots.slice(1).flatMap((k, i) => [1, 2, 3].map((q) => c.pointAt(knots[i] + ((k - knots[i]) * q) / 4) as Vec3));
}

/**
 * The unit normal (along `S_u × S_v`) of a NURBS surface whose controls
 * all lie in one plane within `tol`, or `null` when they do not.
 * @internal
 */
export function flatNormal(s: ImportNurbsSurface, tol: number): Vec3 | null {
    const P = (i: number, j: number) => s.controls[i * s.countV + j];
    let sum: Vec3 = [0, 0, 0];
    for (let i = 0; i + 1 < s.countU; i++) for (let j = 0; j + 1 < s.countV; j++) {
        // Each cell's diagonals: their cross product is twice its (vector) area, along S_u × S_v.
        sum = vec.add(sum, vec.cross(vec.sub(P(i + 1, j + 1), P(i, j)), vec.sub(P(i, j + 1), P(i + 1, j))));
    }
    if (!(Math.hypot(...sum) > 0)) return null;
    const n = vec.unit(sum);
    const d = vec.dot(n, s.controls[0]);
    return s.controls.every((c) => Math.abs(vec.dot(n, c) - d) <= tol) ? n : null;
}

/** Whether the surface's image of a chain strays more than `tol` from the edge's curve anywhere it is sampled.
 * @internal
 */
export function chainOffEdge(chain: TrimChain, S: (x: readonly number[]) => Vec3, e: ShellEdgeCurve, tol: number): boolean {
    const n = e.nurbs;
    if (!n) return false;
    for (const z of chain) for (const s of [0.25, 0.5, 0.75]) {
        const p = S(bezierPoint(z, s));
        if (dist(nurbsCurvePoint(n, paramNearest(n, (x) => dist(x, p))), p) > tol) return true;
    }
    return false;
}

/** A chain run the other way.
 * @internal
 */
export function reverseChain(c: TrimChain): TrimChain {
    return [...c].reverse().map((z) => ({
        controls: [z.controls[3], z.controls[2], z.controls[1], z.controls[0]],
        weights: [z.weights[3], z.weights[2], z.weights[1], z.weights[0]],
    }));
}

/**
 * A chain's first `(u, v)`.
 * @internal
 */
export const chainStart = (c: TrimChain): [number, number] => [c[0].controls[0][0], c[0].controls[0][1]];
/**
 * A chain's last `(u, v)`.
 * @internal
 */
export const chainEnd = (c: TrimChain): [number, number] => { const z = c[c.length - 1].controls[3]; return [z[0], z[1]]; };

/**
 * The straight piece from `a` to `b` as a cubic.
 * @internal
 */
export const straight = (a: [number, number], b: [number, number]): ImportBezier => ({
    controls: [[a[0], a[1], 0], [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3, 0], [a[0] + ((b[0] - a[0]) * 2) / 3, a[1] + ((b[1] - a[1]) * 2) / 3, 0], [b[0], b[1], 0]],
    weights: [1, 1, 1, 1],
});

/** A loop run the other way: its trims in reverse order, each reversed.
 * @internal
 */
export function reverseLoop(trims: ShellTrim[]): ShellTrim[] {
    return [...trims].reverse().map((t) => ({ edge: t.edge, rev: !t.rev, sv: t.ev, ev: t.sv }));
}

/**
 * A trim's chain that lies along the seam of a surface closed that way,
 * moved across to the seam's other side; `null` for a chain off the seam.
 * One pcurve along the seam names one side of it, which a file need not
 * choose by the face (FreeCAD library SimpleChair, OCCT 7.3: a quarter turn
 * of a revolution whose edge at angle 0 is written at `u0`, the face at the
 * domain's end); the trims either side place it.
 * @internal
 */
export function seamOtherSide(c: TrimChain, nurbs: ImportNurbsSurface, closedU: boolean, closedV: boolean): TrimChain | null {
    const [u0, u1, v0, v1] = nurbsDomain(nurbs), pts = c.flatMap((z) => z.controls);
    const gapU = STEP_UV_GAP_REL * (u1 - u0), gapV = STEP_UV_GAP_REL * (v1 - v0);
    const on = (k: 0 | 1, x: number, gap: number) => pts.every((q) => Math.abs(q[k] - x) <= gap);
    const shift = closedU && on(0, u0, gapU) ? [u1 - u0, 0] : closedU && on(0, u1, gapU) ? [u0 - u1, 0]
        : closedV && on(1, v0, gapV) ? [0, v1 - v0] : closedV && on(1, v1, gapV) ? [0, v0 - v1] : null;
    if (!shift) return null;
    const move = (q: Vec3): Vec3 => [q[0] + shift[0], q[1] + shift[1], q[2]];
    return c.map((z) => ({ ...z, controls: [move(z.controls[0]), move(z.controls[1]), move(z.controls[2]), move(z.controls[3])] }));
}
