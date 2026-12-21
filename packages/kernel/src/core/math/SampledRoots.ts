/**
 * Roots of a function of one parameter by sampling: the sign changes
 * bisected to rounding, and the touches (local minima of `|f|` within the
 * tolerance), at resolutions that must agree. Moved from
 * `PlaneFaceIntersection.ts`, where the plane section reads a rail's and a
 * loop piece's crossings of the plane by it.
 *
 * A caller that asks many functions of one curve (the planes of a cutter
 * against one face's loops, ABC 00061923) hands in a {@link RootGrid}: the
 * function's values on a fine grid, read from points it keeps, and how far
 * the function can fall between them. The grid's values ARE the samples'
 * (each resolution's parameters are grid parameters, exactly), and a touch
 * the bound rules out is not searched for, so the answer is the same.
 * @internal
 */
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON } from './tolerances/basis';

/** Parameter slack: breaks closer than this are one. */
const PARAM_EPS = TOLERANCES.railSurfaceParam;
const AGREE_REL = TOLERANCES.curveSurfaceAgreementRel;

/** A sign change or a touch of `f` on `[s0, s1]`.
 * @internal */
export interface Root {
    t: number;
    touch: boolean;
}

/**
 * `f` read already at `i / n` for `i = 0 … n` (`values`), on `[0, 1]`, and
 * `fall`: no point of `f` between two neighboring grid values lies lower
 * in `|f|` than the nearer of them less `fall`.
 * @internal
 */
export interface RootGrid {
    n: number;
    values: Float64Array;
    fall: number;
}

/** Bisection to rounding on a bracket where `pos(a) ≠ pos(b)`.
 * @internal */
export function bisect(f: (s: number) => number, a: number, b: number): number {
    const pa = f(a) > 0;
    let lo = a, hi = b;
    for (let k = 0; k < 200; k++) {
        const m = (lo + hi) / 2;
        if (m <= lo || m >= hi) break;
        if ((f(m) > 0) === pa) lo = m; else hi = m;
    }
    return (lo + hi) / 2;
}

/** Golden-section minimum of `|f|` on `[a, b]`. */
function minAbs(f: (s: number) => number, a: number, b: number): number {
    const g = (Math.sqrt(5) - 1) / 2;
    let x1 = b - g * (b - a), x2 = a + g * (b - a);
    let f1 = Math.abs(f(x1)), f2 = Math.abs(f(x2));
    for (let k = 0; k < 120 && b - a > FLOAT64_EPSILON * Math.max(1, Math.abs(a)); k++) {
        if (f1 < f2) { b = x2; x2 = x1; f2 = f1; x1 = b - g * (b - a); f1 = Math.abs(f(x1)); } else {
            a = x1; x1 = x2; f1 = f2; x2 = a + g * (b - a); f2 = Math.abs(f(x2));
        }
    }
    return (a + b) / 2;
}

/**
 * Roots of `f` on `[s0, s1]`: sign changes bisected to rounding, and local
 * minima of `|f|` within `tol` that do not change sign (touches), sampled
 * at resolutions that must agree on the count. `grid` (on `[0, 1]` only)
 * gives the samples of every resolution it divides.
 * @internal
 */
export function sampledRoots(
    f: (s: number) => number, s0: number, s1: number, tol: number, first = 16, grid?: RootGrid,
): { roots: Root[]; certified: boolean } {
    const run = (n: number): Root[] => {
        const ss: number[] = [], fs: number[] = [];
        const step = grid && s0 === 0 && s1 === 1 && grid.n % n === 0 ? grid.n / n : 0;
        for (let i = 0; i <= n; i++) {
            const s = s0 + ((s1 - s0) * i) / n;
            ss.push(s);
            fs.push(step ? grid!.values[i * step] : f(s));
        }
        const out: Root[] = [];
        for (let i = 0; i < n; i++) if ((fs[i] > 0) !== (fs[i + 1] > 0)) out.push({ t: bisect(f, ss[i], ss[i + 1]), touch: false });
        for (let i = 0; i <= n; i++) {
            const m = Math.abs(fs[i]);
            const l = i > 0 ? Math.abs(fs[i - 1]) : Infinity, r = i < n ? Math.abs(fs[i + 1]) : Infinity;
            if (m > l || m > r) continue;
            const same = (i === 0 || (fs[i - 1] > 0) === (fs[i] > 0)) && (i === n || (fs[i + 1] > 0) === (fs[i] > 0));
            if (!same) continue;
            if (step && lowestOn(grid!, Math.max(0, i - 1) * step, Math.min(n, i + 1) * step) - grid!.fall > tol) continue;
            const s = minAbs(f, ss[Math.max(0, i - 1)], ss[Math.min(n, i + 1)]);
            if (Math.abs(f(s)) <= tol && !out.some((o) => Math.abs(o.t - s) <= PARAM_EPS * Math.abs(s1 - s0))) out.push({ t: s, touch: true });
        }
        return out.sort((p, q) => p.t - q.t);
    };
    let prev = run(first);
    for (let n = first * 2; n <= first * 16; n *= 2) {
        const cur = run(n);
        const agree = cur.length === prev.length
            && cur.every((c, i) => Math.abs(c.t - prev[i].t) <= AGREE_REL * Math.abs(s1 - s0));
        prev = cur;
        if (agree) return { roots: cur, certified: true };
    }
    return { roots: prev, certified: false };
}

/** The least `|value|` of the grid from index `a` to `b`. */
function lowestOn(grid: RootGrid, a: number, b: number): number {
    let low = Infinity;
    for (let k = a; k <= b; k++) low = Math.min(low, Math.abs(grid.values[k]));
    return low;
}
