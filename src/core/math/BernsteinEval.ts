/**
 * Scalar Bernstein evaluation, out of `CurveSurfaceSolve.ts` (its size
 * entry): degrees 1 to 3 unrolled for the root searches that read it by
 * the million.
 * @internal
 */

/**
 * Scalar de Casteljau.
 * @internal
 */
export function evalBernstein(c: readonly number[], s: number): number {
    const n = c.length, r = 1 - s;
    // Degrees 1 to 3 in locals, the same products and sums in the same
    // order as the loop below (bit-identical): the trim containment's
    // root bisection on cubic pieces reads these by the million.
    if (n === 4) {
        const c1 = c[1], c2 = c[2];
        const b0 = r * c[0] + s * c1, b1 = r * c1 + s * c2, b2 = r * c2 + s * c[3];
        const d0 = r * b0 + s * b1, d1 = r * b1 + s * b2;
        return r * d0 + s * d1;
    }
    if (n === 3) {
        const c1 = c[1];
        const b0 = r * c[0] + s * c1, b1 = r * c1 + s * c[2];
        return r * b0 + s * b1;
    }
    if (n === 2) return r * c[0] + s * c[1];
    if (n > BERN.length) BERN = new Float64Array(2 * n); // scratch (no call nests in another)
    const b = BERN; b.set(c);
    for (let k = n - 1; k > 0; k--) for (let i = 0; i < k; i++) b[i] = r * b[i] + s * b[i + 1];
    return b[0];
}
let BERN = new Float64Array(16);

/**
 * `bernsteinRoots(coeffs, eps)` when its first interval, `[0, 1]`, decides
 * it at once: no root (one sign, every coefficient past `eps`), or one
 * crossing (one sign change between ends of opposite sign, every
 * coefficient past `eps`), bisected as `bernsteinRoots` bisects it, with
 * no closure and no subdivision. The same tests in the same order, so the
 * same answer. `null` when the interval needs the general search. The
 * trim containment asks this of cubic trim pieces by the million.
 * @internal
 */
export function decidedBernsteinRoots(coeffs: readonly number[], eps: number): { roots: Array<{ s: number; touch: boolean }>; exhausted: boolean } | null {
    const n = coeffs.length - 1;
    let pos = 0, neg = 0, minAbs = Infinity;
    for (let i = 0; i <= n; i++) {
        const x = coeffs[i];
        if (x > 0) pos++;
        else if (x < 0) neg++;
        const ax = Math.abs(x);
        if (ax < minAbs) minAbs = ax;
    }
    if (minAbs > eps && (pos === 0 || neg === 0)) return { roots: [], exhausted: false };
    if (!(minAbs > eps)) return null;
    let changes = 0, last = 0;
    for (let i = 0; i <= n; i++) {
        const x = coeffs[i];
        const sg = x > 0 ? 1 : x < 0 ? -1 : 0;
        if (sg === 0) continue;
        if (last !== 0 && sg !== last) changes++;
        last = sg;
    }
    if (changes !== 1 || !(coeffs[0] * coeffs[n] < 0)) return null;
    return { roots: [{ s: bisectBernstein(coeffs, 0, 1), touch: false }], exhausted: false };
}

/** `bisectRoot` (`CurveSurfaceSolve.ts`) on `evalBernstein(c, ·)`, step for step. */
function bisectBernstein(c: readonly number[], a: number, b: number): number {
    let fa = evalBernstein(c, a);
    if (fa === 0) return a;
    const fb = evalBernstein(c, b);
    if (fb === 0) return b;
    if (fa * fb > 0) return Math.abs(fa) < Math.abs(fb) ? a : b;
    for (let i = 0; i < 200; i++) {
        const m = 0.5 * (a + b);
        if (m <= a || m >= b) break;
        const fm = evalBernstein(c, m);
        if (fm === 0) return m;
        if ((fm < 0) === (fa < 0)) { a = m; fa = fm; } else { b = m; }
    }
    return 0.5 * (a + b);
}
