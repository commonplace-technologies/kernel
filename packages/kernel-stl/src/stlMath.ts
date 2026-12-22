/**
 * The small linear algebra the STL fitter needs: three-vectors as tuples,
 * the eigenvectors of a small symmetric matrix by the cyclic Jacobi
 * eigenvalue method, and a dense solve by Gaussian elimination with
 * partial pivoting (the normal equations of a fit have at most seven
 * unknowns).
 * @internal
 */
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export type V3 = [number, number, number];

/** @internal */
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
/** @internal */
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
/** @internal */
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
/** @internal */
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** @internal */
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** @internal */
export const len = (a: V3): number => hypot3(a[0], a[1], a[2]);
/** @internal */
export const dist = (a: V3, b: V3): number => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** @internal */
export function unit(a: V3): V3 {
    const l = len(a);
    return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}
/**
 * `p` with its component along unit `a` taken out.
 * @internal
 */
export const reject = (p: V3, a: V3): V3 => sub(p, scale(a, dot(p, a)));

/**

 * A unit vector square to unit `a`.

 * @internal

 */
export function perpendicular(a: V3): V3 {
    const m = Math.abs(a[0]) < Math.abs(a[1]) ? (Math.abs(a[0]) < Math.abs(a[2]) ? 0 : 2) : (Math.abs(a[1]) < Math.abs(a[2]) ? 1 : 2);
    const e: V3 = [0, 0, 0];
    e[m] = 1;
    return unit(reject(e, a));
}

/**
 * Eigenvalues (ascending) and unit eigenvectors of the symmetric `n × n`
 * matrix `m` (row-major, not changed), by the cyclic Jacobi eigenvalue
 * method: plane rotations zero each off-diagonal entry in turn until the
 * off-diagonal part vanishes to the matrix's own scale.
 * @internal
 */
export function symmetricEigen(m: ArrayLike<number>, n: number): { values: number[]; vectors: number[][] } {
    const a = Float64Array.from(m);
    const v = new Float64Array(n * n);
    for (let i = 0; i < n; i++) v[i * n + i] = 1;
    let norm = 0;
    for (let i = 0; i < n * n; i++) norm += a[i] * a[i];
    for (let sweep = 0; sweep < 64; sweep++) {
        let off = 0;
        for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q];
        if (off <= UNIT_ZERO * UNIT_ZERO * norm || off === 0) break;
        for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
            const apq = a[p * n + q];
            if (apq === 0) continue;
            const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
            const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const c = 1 / Math.sqrt(t * t + 1), s = t * c;
            for (let k = 0; k < n; k++) {
                const akp = a[k * n + p], akq = a[k * n + q];
                a[k * n + p] = c * akp - s * akq;
                a[k * n + q] = s * akp + c * akq;
            }
            for (let k = 0; k < n; k++) {
                const apk = a[p * n + k], aqk = a[q * n + k];
                a[p * n + k] = c * apk - s * aqk;
                a[q * n + k] = s * apk + c * aqk;
            }
            for (let k = 0; k < n; k++) {
                const vkp = v[k * n + p], vkq = v[k * n + q];
                v[k * n + p] = c * vkp - s * vkq;
                v[k * n + q] = s * vkp + c * vkq;
            }
        }
    }
    const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[i * n + i] - a[j * n + j]);
    return {
        values: order.map((i) => a[i * n + i]),
        vectors: order.map((i) => Array.from({ length: n }, (_, k) => v[k * n + i])),
    };
}

/**

 * The eigenvector of the 3 × 3 symmetric `m` with the least (`'min'`) or greatest eigenvalue.

 * @internal

 */
export function eigenVector3(m: ArrayLike<number>, which: 'min' | 'max'): { value: number; vector: V3 } {
    const e = symmetricEigen(m, 3);
    const i = which === 'min' ? 0 : 2;
    return { value: e.values[i], vector: unit(e.vectors[i] as V3) };
}

/**
 * Solve `A x = b` (`A` row-major `n × n`) by Gaussian elimination with
 * partial pivoting, or null when `A` is singular to its own scale.
 * @internal
 */
export function solveDense(A: ArrayLike<number>, b: ArrayLike<number>, n: number): number[] | null {
    const m = Float64Array.from(A);
    const x = Float64Array.from(b);
    let big = 0;
    for (let i = 0; i < n * n; i++) big = Math.max(big, Math.abs(m[i]));
    if (big === 0) return null;
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(m[r * n + c]) > Math.abs(m[p * n + c])) p = r;
        if (Math.abs(m[p * n + c]) <= UNIT_ZERO * big) return null;
        if (p !== c) {
            for (let k = 0; k < n; k++) { const t = m[c * n + k]; m[c * n + k] = m[p * n + k]; m[p * n + k] = t; }
            const t = x[c]; x[c] = x[p]; x[p] = t;
        }
        for (let r = c + 1; r < n; r++) {
            const f = m[r * n + c] / m[c * n + c];
            if (f === 0) continue;
            for (let k = c; k < n; k++) m[r * n + k] -= f * m[c * n + k];
            x[r] -= f * x[c];
        }
    }
    const out = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let s = x[r];
        for (let k = r + 1; k < n; k++) s -= m[r * n + k] * out[k];
        out[r] = s / m[r * n + r];
    }
    return out;
}

/**
 * The point nearest, in least squares, to the lines through `points[i]`
 * along unit `dirs[i]` (each weighted): solves
 * `Σ w (I − d dᵀ) x = Σ w (I − d dᵀ) p`. Null when the lines are all
 * parallel.
 * @internal
 */
export function nearestToLines(points: V3[], dirs: V3[], weights?: number[]): V3 | null {
    const A = new Float64Array(9), b = new Float64Array(3);
    for (let i = 0; i < points.length; i++) {
        const d = dirs[i], p = points[i], w = weights ? weights[i] : 1;
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
            const m = w * ((r === c ? 1 : 0) - d[r] * d[c]);
            A[r * 3 + c] += m;
            b[r] += m * p[c];
        }
    }
    const x = solveDense(A, b, 3);
    return x ? [x[0], x[1], x[2]] : null;
}

/**
 * The circle nearest, in algebraic least squares, to the 2D points (the
 * Kåsa circle fit: `x² + y² + D x + E y + F = 0` solved linearly), or
 * null when they are collinear.
 * @internal
 */
export function fitCircle2(xs: number[], ys: number[]): { cx: number; cy: number; r: number } | null {
    const n = xs.length;
    if (n < 3) return null;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    // Scaled to the points' own spread, so a small part's equations are as well posed as a large one's; by a power
    // of two, which scales every product and sum exactly.
    let rms = 0;
    for (let i = 0; i < n; i++) rms += (xs[i] - mx) ** 2 + (ys[i] - my) ** 2;
    rms = Math.sqrt(rms / n);
    if (!(rms > 0)) return null;
    const spread = 2 ** Math.round(libm.log2(rms));
    const A = new Float64Array(9), b = new Float64Array(3);
    for (let i = 0; i < n; i++) {
        const x = (xs[i] - mx) / spread, y = (ys[i] - my) / spread, row = [x, y, 1], rhs = -(x * x + y * y);
        for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) A[r * 3 + c] += row[r] * row[c]; b[r] += row[r] * rhs; }
    }
    const s = solveDense(A, b, 3);
    if (!s) return null;
    const cx = -s[0] / 2, cy = -s[1] / 2, rr = cx * cx + cy * cy - s[2];
    if (!(rr > 0)) return null;
    return { cx: cx * spread + mx, cy: cy * spread + my, r: Math.sqrt(rr) * spread };
}
