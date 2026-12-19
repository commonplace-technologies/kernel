/**
 * The minimax (Chebyshev, L∞) fit of a surface to points: the surface of
 * a given kind whose largest distance from the points is least, where a
 * least-squares fit makes the sum of squared distances least. A fit that
 * must hold every point within a gap needs this one: a least-squares fit
 * can leave one point outside the gap when a minimax fit of the same kind
 * holds them all.
 *
 * The fit is the Pólya algorithm: the Lp fit (least sum of the p-th powers
 * of the distances) tends to the minimax fit as p grows, so the
 * least-squares fit (p = 2) is carried through p = 4, 8, 16, … up to
 * {@link STL_MINIMAX_P}, each fit starting from the last. Each Lp fit is
 * Gauss–Newton with Levenberg–Marquardt damping on the distances weighted
 * by |r|^(p−2) (the Newton step of the Lp norm is the weighted
 * least-squares step over p − 1), with the distances' Jacobian in closed
 * form (`stlFit`'s `parameterize`). The result is the surface met on the
 * way with the least largest distance, so it is never farther off than the
 * least-squares fit it starts from.
 * @internal
 */
import { maxDeviation, parameterize, subsample } from './stlFit';
import { signedDistance, type FitSurface } from './stlSurface';
import { solveDense, type V3 } from './stlMath';
import { UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { STL_FIT_ITERATIONS, STL_FIT_PROGRESS, STL_FIT_SAMPLE_POINTS, STL_MINIMAX_P } from '@commonplace-technologies/kernel/step-support';

/**
 * The minimax fit of `start`'s kind to `points`, from `start` (the
 * least-squares fit of the same points).
 * @internal
 */
export function minimaxFit(start: FitSurface, points: readonly V3[]): FitSurface {
    let best = start, bestDev = maxDeviation(start, points);
    if (points.length < 3 || !(bestDev > 0)) return best;
    let current = start;
    for (let p = 4; p <= STL_MINIMAX_P; p *= 2) {
        const next = lpFit(current, workingSet(current, points), p);
        if (!next) break;
        current = next;
        const d = maxDeviation(current, points);
        if (d < bestDev) { best = current; bestDev = d; }
    }
    return best;
}

/**
 * The points an Lp fit reads: evenly spread ones, and the ones farthest
 * from `s`, which set the largest distance a spread sample could miss.
 */
function workingSet(s: FitSurface, points: readonly V3[]): V3[] {
    if (points.length <= STL_FIT_SAMPLE_POINTS) return [...points];
    const far = points.map((p, i) => ({ i, d: Math.abs(signedDistance(s, p)) })).sort((a, b) => b.d - a.d).slice(0, STL_FIT_SAMPLE_POINTS / 4);
    return [...subsample(points), ...far.map((f) => points[f.i])];
}

/** The Lp fit of `start`'s kind to `points`, refined from `start`; null when no surface could be made. */
function lpFit(start: FitSurface, points: readonly V3[], p: number): FitSurface | null {
    const { x0, make, row } = parameterize(start);
    const k = x0.length, n = points.length;
    const first = make(x0);
    if (!first) return null;
    // Distances are scaled by the start's largest, so their p-th powers stay in range.
    const m = maxDeviation(first, points);
    if (!(m > 0)) return first;
    const residuals = (x: number[]): Float64Array | null => {
        const s = make(x);
        if (!s) return null;
        const r = new Float64Array(n);
        for (let i = 0; i < n; i++) r[i] = signedDistance(s, points[i]) / m;
        return r;
    };
    const cost = (r: Float64Array) => { let c = 0; for (const v of r) c += Math.abs(v) ** p; return c; };
    let x = x0.slice();
    let r = residuals(x)!;
    let c = cost(r);
    let lambda = 0.001; // the damping a Levenberg–Marquardt run starts from (Marquardt, 1963), not a tolerance
    const J = new Float64Array(k);
    for (let it = 0; it < STL_FIT_ITERATIONS; it++) {
        const f = make(x)!;
        const A = new Float64Array(k * k), g = new Float64Array(k);
        for (let i = 0; i < n; i++) {
            const d = row(x, f, points[i], J, 0) / m;
            const w = Math.abs(d) ** (p - 2);
            for (let a = 0; a < k; a++) {
                const ja = J[a] / m;
                g[a] += w * ja * d;
                for (let b = 0; b < k; b++) A[a * k + b] += w * ja * (J[b] / m);
            }
        }
        let improved = false;
        for (let tries = 0; tries < 12; tries++) {
            const D = A.slice();
            for (let a = 0; a < k; a++) D[a * k + a] += lambda * (A[a * k + a] || 1);
            const step = solveDense(D, g, k);
            if (!step) { lambda *= 10; continue; }
            const xn = x.map((v, i) => v - step[i] / (p - 1));
            const rn = residuals(xn);
            const cn = rn ? cost(rn) : Infinity;
            if (rn && cn < c) {
                const gain = c - cn;
                x = xn; r = rn; c = cn; lambda = Math.max(lambda / 10, UNIT_ZERO);
                improved = gain > STL_FIT_PROGRESS * c;
                break;
            }
            lambda *= 10;
        }
        if (!improved) break;
    }
    return make(x);
}
