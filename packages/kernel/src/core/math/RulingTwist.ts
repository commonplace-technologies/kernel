import type { Vector3 } from './linear';

/**
 * The exact developability test of a (1, 3) Bézier patch: the twist
 * polynomial of its rulings.
 *
 * A patch `X(u, v) = (1 − v)·a(u) + v·b(u)` between two cubic rails is a
 * ruled surface whose ruling at `u` is the line through `a(u)` and `b(u)`.
 * It is developable exactly when its tangent plane is constant along every
 * ruling, which in homogeneous coordinates `a = (w_A·A, w_A)`,
 * `b = (w_B·B, w_B)` reads
 *
 *     f(u) = det(a(u), a'(u), b(u), b'(u)) ≡ 0
 *
 * (the points `a, a', b, b'` span the tangent planes along the ruling; for
 * polynomial rails, `w ≡ 1`, it is `det(B − A, A', B') ≡ 0`, the residual
 * the Developable Brush colors each ruling by). `f` is a polynomial of degree at most 10 in `u`,
 * so it vanishes identically exactly when all eleven of its Bernstein
 * coefficients vanish. This module computes those coefficients and returns
 * the largest one relative to the patch's scale.
 *
 * Why not the control quads alone: every control quad
 * `(A_j, A_{j+1}, B_j, B_{j+1})` being planar (the "ladder") is necessary
 * at the two end quads but not sufficient. Lang & Röschel (1992) state the
 * condition for (1, n) patches as a system of equations, and Shelden's
 * reduction of it for (1, 2) patches (2002, eq. VI.15) needs, beyond the
 * ladder, a quadratic condition on the middle weight that can have no real
 * root. A cubic pair built by `B_{j+1} = A_j + a_j(A_{j+1} − A_j) +
 * b_j(B_j − A_j)` has every quad planar for any `a_j, b_j`, yet its rulings
 * twist for general varying `(a_j, b_j)`; constant `(a, b)` is developable.
 * The twist polynomial decides all of these cases.
 * @internal
 */

/** Binomial coefficients `C(n, k)` for `n ≤ 10`. */
const BINOM: readonly (readonly number[])[] = (() => {
    const rows: number[][] = [[1]];
    for (let n = 1; n <= 10; n++) {
        const prev = rows[n - 1];
        const row = [1];
        for (let k = 1; k < n; k++) row.push(prev[k - 1] + prev[k]);
        row.push(1);
        rows.push(row);
    }
    return rows;
})();

/** Bernstein coefficients of a polynomial on `[0, 1]`; degree = length − 1. */
type Bern = number[];

function derivative(p: Bern): Bern {
    const n = p.length - 1;
    const out: Bern = [];
    for (let i = 0; i < n; i++) out.push(n * (p[i + 1] - p[i]));
    return out;
}

function product(p: Bern, q: Bern): Bern {
    const m = p.length - 1;
    const n = q.length - 1;
    const out: Bern = new Array<number>(m + n + 1).fill(0);
    for (let i = 0; i <= m; i++) {
        for (let j = 0; j <= n; j++) {
            out[i + j] += BINOM[m][i] * BINOM[n][j] * p[i] * q[j];
        }
    }
    for (let k = 0; k <= m + n; k++) out[k] /= BINOM[m + n][k];
    return out;
}

function sub(p: Bern, q: Bern): Bern {
    return p.map((x, i) => x - q[i]);
}

/** `p_i·q_j − p_j·q_i` for two homogeneous polynomial curves `p`, `q`. */
function minor(p: readonly Bern[], q: readonly Bern[], i: number, j: number): Bern {
    return sub(product(p[i], q[j]), product(p[j], q[i]));
}

/** The four homogeneous coordinate polynomials of a weighted cubic. */
function homogeneous(controls: readonly Vector3[], weights: readonly number[]): Bern[] {
    return [
        controls.map((c, k) => weights[k] * c.x),
        controls.map((c, k) => weights[k] * c.y),
        controls.map((c, k) => weights[k] * c.z),
        [...weights],
    ];
}

/**
 * Bernstein coefficients of `det(a, a', b, b')`, by the Laplace expansion
 * along the 2×2 minors of the columns `(a, a')` and `(b, b')`.
 */
function twistCoefficients(a: readonly Bern[], b: readonly Bern[]): Bern {
    // Every minor below is degree 5 (cubic × quadratic), so the six
    // products share degree 10 and add coefficient by coefficient.
    const da = a.map(derivative);
    const db = b.map(derivative);
    // Pairs (i, j | k, l) with the sign of the permutation (i, j, k, l).
    const pairs: readonly [number, number, number, number, number][] = [
        [0, 1, 2, 3, 1], [0, 2, 1, 3, -1], [0, 3, 1, 2, 1],
        [1, 2, 0, 3, 1], [1, 3, 0, 2, -1], [2, 3, 0, 1, 1],
    ];
    let sum: Bern | null = null;
    for (const [i, j, k, l, sign] of pairs) {
        const term = product(minor(a, da, i, j), minor(b, db, k, l));
        if (sum === null) sum = term.map((x) => sign * x);
        else for (let t = 0; t < term.length; t++) sum[t] += sign * term[t];
    }
    return sum ?? [];
}

function maxNorm(points: readonly Vector3[], f: (k: number) => Vector3 | null): number {
    let m = 0;
    for (let k = 0; k < points.length; k++) {
        const v = f(k);
        if (v) m = Math.max(m, v.length());
    }
    return m;
}

/**
 * The largest Bernstein coefficient of the twist polynomial `det(a, a', b,
 * b')`, divided by the patch's scale `W_A²·W_B²·|d|·|A'|·|B'|` (largest
 * weights, control ruling and control-polygon legs). Dimensionless: 0 on
 * an exactly developable patch up to rounding (around 1e-15), and of order
 * 1 on a patch whose rulings visibly twist. Returns `Infinity` when the
 * scale is degenerate (a rail collapsed to a point, or every ruling zero).
 *
 * `weightsA` / `weightsB` default to all ones (non-rational rails).
 * @internal
 */
export function rulingTwistRatio(
    controlsA: readonly [Vector3, Vector3, Vector3, Vector3],
    controlsB: readonly [Vector3, Vector3, Vector3, Vector3],
    weightsA: readonly [number, number, number, number] = [1, 1, 1, 1],
    weightsB: readonly [number, number, number, number] = [1, 1, 1, 1],
): number {
    // The determinant is invariant under translation (a projective map of
    // determinant 1); taking A_0 as origin keeps far-from-origin parts
    // from swamping the cancellation.
    const o = controlsA[0];
    const local = (cs: readonly Vector3[]): Vector3[] => cs.map((c) => c.clone().sub(o));
    const coeffs = twistCoefficients(homogeneous(local(controlsA), weightsA), homogeneous(local(controlsB), weightsB));
    let worst = 0;
    for (const c of coeffs) worst = Math.max(worst, Math.abs(c));
    const rung = maxNorm(controlsA, (k) => controlsB[k].clone().sub(controlsA[k]));
    const legA = 3 * maxNorm(controlsA, (k) => (k < 3 ? controlsA[k + 1].clone().sub(controlsA[k]) : null));
    const legB = 3 * maxNorm(controlsB, (k) => (k < 3 ? controlsB[k + 1].clone().sub(controlsB[k]) : null));
    const wA = Math.max(...weightsA.map(Math.abs));
    const wB = Math.max(...weightsB.map(Math.abs));
    const scale = wA * wA * wB * wB * rung * legA * legB;
    if (!(scale > 0) || !Number.isFinite(scale)) return Infinity;
    return worst / scale;
}
