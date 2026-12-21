/**
 * Rational Bézier patch evaluation without allocation in the inner loop.
 *
 * The kernel's hottest evaluator (`patchSurface`'s point, read by trim
 * searches, projections and intersection walks) used to build the
 * Bernstein basis and its derivative as fresh arrays, sum the partials it
 * did not need, and hand back three new vectors per call. Here the basis
 * goes into scratch buffers, the point-only read sums the point alone, and
 * the full read writes into vectors the caller owns.
 *
 * The arithmetic is the same, term for term and in the same order, as the
 * evaluator it replaces, so every value is bit-for-bit what it was.
 *
 * Single-threaded: the scratch buffers are module state, never held across
 * a call.
 * @internal
 */
import type { Vector3 } from './linear';
import type { Hom } from './CurveSurfaceSolve';

/** Basis buffers, grown on demand for a degree above the common ones. */
let bu = new Float64Array(8), du_ = new Float64Array(8);
let bv = new Float64Array(8), dv_ = new Float64Array(8);
let low = new Float64Array(8), nextLow = new Float64Array(8);

function ensure(n: number): void {
    if (bu.length > n) return;
    const m = 2 * (n + 1);
    bu = new Float64Array(m); du_ = new Float64Array(m);
    bv = new Float64Array(m); dv_ = new Float64Array(m);
    low = new Float64Array(m); nextLow = new Float64Array(m);
}

/**
 * The Bernstein basis of degree `n ≥ 1` at `t` into `b[0..n]`, and its
 * derivative into `d[0..n]` when `d` is given.
 */
function basisInto(n: number, t: number, b: Float64Array, d: Float64Array | null): void {
    const s = 1 - t;
    if (n === 3) {
        b[0] = s * s * s; b[1] = 3 * s * s * t; b[2] = 3 * s * t * t; b[3] = t * t * t;
        if (d) { d[0] = -3 * s * s; d[1] = 3 * s * s - 6 * s * t; d[2] = 6 * s * t - 3 * t * t; d[3] = 3 * t * t; }
        return;
    }
    // Degree n − 1 by the triangle, then B_{i,n} and B'_{i,n} = n (B_{i−1,n−1} − B_{i,n−1}).
    let lo = low, nx = nextLow;
    lo[0] = 1;
    for (let k = 1; k < n; k++) {
        for (let i = 0; i <= k; i++) nx[i] = 0;
        for (let i = 0; i < k; i++) { nx[i] += s * lo[i]; nx[i + 1] += t * lo[i]; }
        const tmp = lo; lo = nx; nx = tmp;
    }
    for (let i = 0; i <= n; i++) b[i] = 0;
    for (let i = 0; i < n; i++) { b[i] += s * lo[i]; b[i + 1] += t * lo[i]; }
    if (d) for (let i = 0; i <= n; i++) d[i] = n * ((i > 0 ? lo[i - 1] : 0) - (i < n ? lo[i] : 0));
}

/**
 * The point of the rational `(du + 1) × (dv + 1)` patch `H` (row-major
 * along u) at `(u, v)`, into `out`.
 * @internal
 */
export function patchPointInto(H: readonly Hom[], u: number, v: number, du: number, dv: number, out: Vector3): Vector3 {
    ensure(Math.max(du, dv));
    basisInto(du, u, bu, null);
    basisInto(dv, v, bv, null);
    let x = 0, y = 0, z = 0, w = 0;
    for (let i = 0; i <= du; i++) {
        const bi = bu[i];
        for (let j = 0; j <= dv; j++) {
            const h = H[i * (dv + 1) + j];
            const c = bi * bv[j];
            x += c * h[0]; y += c * h[1]; z += c * h[2]; w += c * h[3];
        }
    }
    return out.set(x / w, y / w, z / w);
}

/**
 * The point and first partials of the patch at `(u, v)` (homogeneous
 * quotient rule), into `p`, `su`, `sv`.
 * @internal
 */
export function patchEvalInto(
    H: readonly Hom[], u: number, v: number, du: number, dv: number,
    p: Vector3, su: Vector3, sv: Vector3,
): void {
    ensure(Math.max(du, dv));
    basisInto(du, u, bu, du_);
    basisInto(dv, v, bv, dv_);
    let x = 0, y = 0, z = 0, w = 0;
    let xu = 0, yu = 0, zu = 0, wu = 0;
    let xv = 0, yv = 0, zv = 0, wv = 0;
    for (let i = 0; i <= du; i++) {
        for (let j = 0; j <= dv; j++) {
            const h = H[i * (dv + 1) + j];
            const c = bu[i] * bv[j], cu = du_[i] * bv[j], cv = bu[i] * dv_[j];
            x += c * h[0]; y += c * h[1]; z += c * h[2]; w += c * h[3];
            xu += cu * h[0]; yu += cu * h[1]; zu += cu * h[2]; wu += cu * h[3];
            xv += cv * h[0]; yv += cv * h[1]; zv += cv * h[2]; wv += cv * h[3];
        }
    }
    p.set(x / w, y / w, z / w);
    su.set(xu - p.x * wu, yu - p.y * wu, zu - p.z * wu).divideScalar(w);
    sv.set(xv - p.x * wv, yv - p.y * wv, zv - p.z * wv).divideScalar(w);
}
