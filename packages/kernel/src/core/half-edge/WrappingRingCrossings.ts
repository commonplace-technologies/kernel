/**
 * ADR-026 4c-X — where a circle wider than its closed band meets itself
 * and the band's rulings, read along its `(u, v)` (for
 * `DevelopedCircleCrossing`'s wrapping circle). Pure: the ring is a
 * function of its parameter.
 * @internal
 */
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';

/** Samples of the ring for seeding its own crossings. */
const WRAP_SAMPLES = 512;
/** Newton's difference step and settled step for those crossings (curve parameters). */
const WRAP_DIFF = 1 / (1 << 22);
const WRAP_SETTLE = 64 * FLOAT64_EPSILON;

/**
 * Where a circle round a closed band meets itself: the parameters `t₁`,
 * `t₂` at which its point is the same point of the wall, one period apart
 * in `u` (`ring(t₁) = ring(t₂) + (1, 0)`), each pair solved by Newton from
 * the crossings of its `(u, v)` polyline with that polyline moved a period
 * over. `'too-wide'` when it also meets the copy two periods over (it goes
 * more than twice round); `null` when the ring cannot be read.
 * @internal
 */
export function ringSelfCrossings(uvAt: (t: number) => [number, number] | null): Array<[number, number]> | 'too-wide' | null {
    const n = WRAP_SAMPLES;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= n; i++) {
        const p = uvAt(i / n);
        if (!p) return null;
        pts.push(p);
    }
    // (The ring is closed: its last sample is its first.)
    pts[n] = [pts[0][0], pts[0][1]];
    const out: Array<[number, number]> = [];
    for (const k of [1, 2]) {
        for (let i = 0; i < n; i++) {
            const a = pts[i], b = pts[i + 1];
            for (let j = 0; j < n; j++) {
                const c: [number, number] = [pts[j][0] + k, pts[j][1]], d: [number, number] = [pts[j + 1][0] + k, pts[j + 1][1]];
                if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.min(a[0], b[0]) > Math.max(c[0], d[0])) continue;
                if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.min(a[1], b[1]) > Math.max(c[1], d[1])) continue;
                const hit = segmentCross(a, b, c, d);
                if (!hit) continue;
                if (k === 2) return 'too-wide';
                const sol = solveSelfCrossing(uvAt, (i + hit[0]) / n, (j + hit[1]) / n, k);
                if (!sol) return null;
                const wrap = (t: number) => { const x = t - Math.floor(t); return x >= 1 ? 0 : x; };
                const pair: [number, number] = [wrap(sol[0]), wrap(sol[1])];
                if (!out.some((q) => Math.abs(q[0] - pair[0]) <= TOLERANCES.curveSplitParamInset)) out.push(pair);
            }
        }
    }
    return out;
}

/** Where segments `a b` and `c d` cross: the parameter along each, or `null`. */
function segmentCross(
    a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[],
): [number, number] | null {
    const d1x = b[0] - a[0], d1y = b[1] - a[1], d2x = d[0] - c[0], d2y = d[1] - c[1];
    const den = d1x * d2y - d1y * d2x;
    if (den === 0) return null;
    const s = ((c[0] - a[0]) * d2y - (c[1] - a[1]) * d2x) / den;
    const t = ((c[0] - a[0]) * d1y - (c[1] - a[1]) * d1x) / den;
    return s >= 0 && s <= 1 && t >= 0 && t <= 1 ? [s, t] : null;
}

/** Newton on `ring(t₁) − ring(t₂) − (k, 0) = 0`. */
function solveSelfCrossing(
    uvAt: (t: number) => [number, number] | null, t1: number, t2: number, k: number,
): [number, number] | null {
    for (let it = 0; it < 40; it++) {
        const p = uvAt(t1), q = uvAt(t2);
        const p1 = uvAt(t1 + WRAP_DIFF), p0 = uvAt(t1 - WRAP_DIFF), q1 = uvAt(t2 + WRAP_DIFF), q0 = uvAt(t2 - WRAP_DIFF);
        if (!p || !q || !p1 || !p0 || !q1 || !q0) return null;
        // (`u` is continuous within one turn of the ring; a difference
        // across its `t = 0` is put back on the same sheet.)
        const fu = p[0] - q[0] - k, fv = p[1] - q[1];
        const a11 = (p1[0] - p0[0] - Math.round(p1[0] - p0[0])) / (2 * WRAP_DIFF), a21 = (p1[1] - p0[1]) / (2 * WRAP_DIFF);
        const a12 = -(q1[0] - q0[0] - Math.round(q1[0] - q0[0])) / (2 * WRAP_DIFF), a22 = -(q1[1] - q0[1]) / (2 * WRAP_DIFF);
        const det = a11 * a22 - a12 * a21;
        if (!(Math.abs(det) > 0)) return null;
        const d1 = -(a22 * fu - a12 * fv) / det;
        const d2 = -(-a21 * fu + a11 * fv) / det;
        t1 += d1;
        t2 += d2;
        if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
        if (Math.abs(d1) <= WRAP_SETTLE && Math.abs(d2) <= WRAP_SETTLE) return [t1, t2];
    }
    return null;
}

/**
 * The ring's parameters where it crosses the ruling `u ≡ u0` (any period).
 * @internal
 */
export function rulingCrossings(uvAt: (t: number) => [number, number] | null, u0: number): number[] | null {
    const n = WRAP_SAMPLES;
    const us: number[] = [];
    for (let i = 0; i <= n; i++) {
        const p = uvAt(i / n);
        if (!p) return null;
        us.push(p[0]);
    }
    const lo = Math.floor(Math.min(...us) - u0), hi = Math.ceil(Math.max(...us) - u0);
    const out: number[] = [];
    for (let k = lo; k <= hi; k++) {
        const g = (t: number) => { const p = uvAt(t); return p ? p[0] - u0 - k : NaN; };
        for (let i = 0; i < n; i++) {
            const g0 = us[i] - u0 - k, g1 = us[i + 1] - u0 - k;
            if (g0 === 0) { out.push(i / n); continue; }
            if ((g0 < 0) === (g1 < 0) || g1 === 0) continue;
            const t = bisect(g, i / n, (i + 1) / n, g0);
            if (t !== null) out.push(t);
        }
    }
    return out;
}

/** A sign change of `g` on `[a, b]`, by bisection to rounding. */
function bisect(g: (t: number) => number, a: number, b: number, ga: number): number | null {
    let lo = a, hi = b, glo = ga;
    for (let i = 0; i < 64 && hi - lo > FLOAT64_EPSILON * Math.max(1, Math.abs(hi)); i++) {
        const m = 0.5 * (lo + hi);
        const gm = g(m);
        if (!Number.isFinite(gm)) return null;
        if (gm === 0) return m;
        if ((gm < 0) === (glo < 0)) { lo = m; glo = gm; } else hi = m;
    }
    return 0.5 * (lo + hi);
}
