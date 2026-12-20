/**
 * The NURBS core (slice N1): B-spline spans and bases, curve and surface
 * points and derivatives, knot insertion and Bézier extraction, on plain
 * arrays. No kernel or three types, so the import oracle, the STEP reader
 * and writer and the kernel can all read it.
 *
 * Algorithms are Piegl & Tiller, *The NURBS Book* (2nd ed.): A2.1 span,
 * A2.2 basis, the §2.3 derivative recurrence (written from its formula),
 * A3.6 surface derivatives, A4.2 / A4.4 rational derivatives, A5.1 knot insertion, A5.6 Bézier
 * decomposition. Rational curves and surfaces are held homogeneous:
 * `(w·x, w·y, w·z, w)` per control.
 *
 * Conventions, as `importNurbs` and `NurbsSurfaceMath` hold them: knots
 * are clamped, `count + degree + 1` long; a surface's net is row-major
 * along u (`index = i · countV + j`).
 * @module
 */

/**
 * A homogeneous B-spline curve of any dimension `dim` (4 for a rational curve in space).
 * @internal
 */
export interface HomCurve {
    readonly degree: number;
    readonly knots: readonly number[];
    /** `count · dim` numbers, control by control. */
    readonly hom: Float64Array;
    readonly dim: number;
}

/**
 * A rational surface, homogeneous: `countU · countV · 4` numbers, row-major along u.
 * @internal
 */
export interface HomSurface {
    readonly degreeU: number;
    readonly degreeV: number;
    readonly countU: number;
    readonly countV: number;
    readonly knotsU: readonly number[];
    readonly knotsV: readonly number[];
    readonly hom: Float64Array;
}

/**
 * The knot span holding `t` (A2.1), for `count` controls of degree `d`:
 * the `i` with `k[i] ≤ t < k[i + 1]`, clamped into `[d, count − 1]`, so
 * the domain's end reads the last span.
 * @internal
 */
export function findSpan(k: readonly number[], count: number, d: number, t: number): number {
    if (t >= k[count]) return count - 1;
    if (t <= k[d]) return d;
    let lo = d, hi = count;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (t < k[mid]) hi = mid; else lo = mid;
    }
    return lo;
}

/** Scratch for {@link basisInto}, grown on demand. */
let left = new Float64Array(16), right = new Float64Array(16);

function ensureScratch(d: number): void {
    if (left.length > d) return;
    left = new Float64Array(2 * (d + 1));
    right = new Float64Array(2 * (d + 1));
}

/**
 * The `d + 1` nonzero basis functions at `t` in span `i` (A2.2), into
 * `out[0..d]`. A zero denominator (a repeated knot) contributes zero.
 * Allocates nothing.
 * @internal
 */
export function basisInto(k: readonly number[], i: number, d: number, t: number, out: Float64Array | number[]): Float64Array | number[] {
    ensureScratch(d);
    out[0] = 1;
    for (let j = 1; j <= d; j++) {
        left[j] = t - k[i + 1 - j];
        right[j] = k[i + j] - t;
        let saved = 0;
        for (let r = 0; r < j; r++) {
            const den = right[r + 1] + left[j - r];
            const tmp = den === 0 ? 0 : out[r] / den;
            out[r] = saved + right[r + 1] * tmp;
            saved = left[j - r] * tmp;
        }
        out[j] = saved;
    }
    return out;
}

/**
 * The nonzero basis functions and their derivatives up to order `n` at
 * `t` in span `i`: `ders[m][r]` is the `m`-th derivative of
 * `N_{i−d+r, d}`. Orders above `d` are zero.
 *
 * Built from the two textbook recurrences (de Boor 1978; Piegl and Tiller
 * 1997, §2.2–2.3), written here from the formulas: first the nonzero
 * functions of every degree `p ≤ d` by Cox–de Boor,
 * `N_{j,p} = (t − k_j)/(k_{j+p} − k_j)·N_{j,p−1} + (k_{j+p+1} − t)/(k_{j+p+1} − k_{j+1})·N_{j+1,p−1}`,
 * then each derivative order `m` by raising degree `d − m` to `d` with
 * `D N_{j,q} = q·(N_{j,q−1}/(k_{j+q} − k_j) − N_{j+1,q−1}/(k_{j+q+1} − k_{j+1}))`,
 * one order of derivative per degree. A zero denominator (a repeated
 * knot) contributes zero.
 * @internal
 */
export function dersBasis(k: readonly number[], i: number, d: number, t: number, n: number): Float64Array[] {
    // byDegree[p][r] = N_{i−p+r, p}(t), r = 0..p: the functions of degree p nonzero in span i.
    const byDegree: Float64Array[] = [Float64Array.of(1)];
    for (let p = 1; p <= d; p++) {
        const lower = byDegree[p - 1], row = new Float64Array(p + 1);
        for (let r = 0; r <= p; r++) {
            const j = i - p + r;
            let v = 0;
            if (r > 0) {
                const den = k[j + p] - k[j];
                if (den !== 0) v += ((t - k[j]) / den) * lower[r - 1];
            }
            if (r < p) {
                const den = k[j + p + 1] - k[j + 1];
                if (den !== 0) v += ((k[j + p + 1] - t) / den) * lower[r];
            }
            row[r] = v;
        }
        byDegree.push(row);
    }
    const ders: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(d + 1));
    ders[0].set(byDegree[d]);
    for (let m = 1; m <= Math.min(n, d); m++) {
        // The m-th derivative of degree d, from degree d − m by m raising steps.
        let cur = byDegree[d - m];
        for (let q = d - m + 1; q <= d; q++) {
            const next = new Float64Array(q + 1);
            for (let r = 0; r <= q; r++) {
                const j = i - q + r;
                let v = 0;
                if (r > 0) {
                    const den = k[j + q] - k[j];
                    if (den !== 0) v += cur[r - 1] / den;
                }
                if (r < q) {
                    const den = k[j + q + 1] - k[j + 1];
                    if (den !== 0) v -= cur[r] / den;
                }
                next[r] = q * v;
            }
            cur = next;
        }
        ders[m].set(cur);
    }
    return ders;
}

/**
 * Homogeneous controls from points and weights: `(w·x, w·y, w·z, w)`.
 * `xyz` holds three numbers per control.
 * @internal
 */
export function toHomogeneous(xyz: ArrayLike<number>, weights: ArrayLike<number>): Float64Array {
    const n = weights.length;
    const out = new Float64Array(4 * n);
    for (let i = 0; i < n; i++) {
        const w = weights[i];
        out[4 * i] = xyz[3 * i] * w;
        out[4 * i + 1] = xyz[3 * i + 1] * w;
        out[4 * i + 2] = xyz[3 * i + 2] * w;
        out[4 * i + 3] = w;
    }
    return out;
}

/** Basis scratch for the point evaluators. */
let nu = new Float64Array(16), nv = new Float64Array(16);

function ensureBasis(d: number): void {
    if (nu.length > d) return;
    nu = new Float64Array(2 * (d + 1));
    nv = new Float64Array(2 * (d + 1));
}

/**
 * The point of a rational surface at `(u, v)`, clamped to its domain, into
 * `out[0..2]`. Allocates nothing.
 * @internal
 */
export function surfacePointInto(s: HomSurface, u: number, v: number, out: Float64Array | number[]): Float64Array | number[] {
    const { degreeU: p, degreeV: q, countU, countV, knotsU, knotsV, hom } = s;
    ensureBasis(Math.max(p, q));
    const iu = findSpan(knotsU, countU, p, u), iv = findSpan(knotsV, countV, q, v);
    basisInto(knotsU, iu, p, Math.min(Math.max(u, knotsU[p]), knotsU[countU]), nu);
    basisInto(knotsV, iv, q, Math.min(Math.max(v, knotsV[q]), knotsV[countV]), nv);
    let x = 0, y = 0, z = 0, w = 0;
    for (let a = 0; a <= p; a++) {
        const row = (iu - p + a) * countV + (iv - q);
        for (let b = 0; b <= q; b++) {
            const h = 4 * (row + b), c = nu[a] * nv[b];
            x += hom[h] * c; y += hom[h + 1] * c; z += hom[h + 2] * c; w += hom[h + 3] * c;
        }
    }
    out[0] = x / w; out[1] = y / w; out[2] = z / w;
    return out;
}

/**
 * A rational surface's point and its partials up to total order `n` at
 * `(u, v)` (A3.6 on the homogeneous net, then A4.4): `skl[k][l]` is
 * `∂^{k+l} S / ∂u^k ∂v^l`, three numbers each.
 * @internal
 */
export function surfaceDerivs(s: HomSurface, u: number, v: number, n: number): number[][][] {
    const { degreeU: p, degreeV: q, countU, countV, knotsU, knotsV, hom } = s;
    const uc = Math.min(Math.max(u, knotsU[p]), knotsU[countU]);
    const vc = Math.min(Math.max(v, knotsV[q]), knotsV[countV]);
    const iu = findSpan(knotsU, countU, p, uc), iv = findSpan(knotsV, countV, q, vc);
    const Nu = dersBasis(knotsU, iu, p, uc, n), Nv = dersBasis(knotsV, iv, q, vc, n);
    // Homogeneous derivatives Aw[k][l] (4 numbers).
    const Aw: number[][][] = [];
    for (let k = 0; k <= n; k++) {
        Aw.push([]);
        for (let l = 0; l + k <= n; l++) {
            const acc = [0, 0, 0, 0];
            if (k <= p && l <= q) {
                for (let a = 0; a <= p; a++) {
                    const row = (iu - p + a) * countV + (iv - q);
                    for (let b = 0; b <= q; b++) {
                        const h = 4 * (row + b), c = Nu[k][a] * Nv[l][b];
                        acc[0] += hom[h] * c; acc[1] += hom[h + 1] * c; acc[2] += hom[h + 2] * c; acc[3] += hom[h + 3] * c;
                    }
                }
            }
            Aw[k].push(acc);
        }
    }
    // A4.4: SKL = (A^{(k,l)} − Σ binomial terms of w-derivatives × SKL) / w.
    const skl: number[][][] = [];
    for (let k = 0; k <= n; k++) {
        skl.push([]);
        for (let l = 0; l + k <= n; l++) {
            const vv = [Aw[k][l][0], Aw[k][l][1], Aw[k][l][2]];
            for (let j = 1; j <= l; j++) {
                const c = binomial(l, j) * Aw[0][j][3];
                for (let m = 0; m < 3; m++) vv[m] -= c * skl[k][l - j][m];
            }
            for (let i = 1; i <= k; i++) {
                const ci = binomial(k, i) * Aw[i][0][3];
                for (let m = 0; m < 3; m++) vv[m] -= ci * skl[k - i][l][m];
                const v2 = [0, 0, 0];
                for (let j = 1; j <= l; j++) {
                    const c = binomial(l, j) * Aw[i][j][3];
                    for (let m = 0; m < 3; m++) v2[m] += c * skl[k - i][l - j][m];
                }
                for (let m = 0; m < 3; m++) vv[m] -= binomial(k, i) * v2[m];
            }
            const w = Aw[0][0][3];
            skl[k].push([vv[0] / w, vv[1] / w, vv[2] / w]);
        }
    }
    return skl;
}

/**
 * A curve's point and derivatives up to order `n` at `t` (A3.2 on the
 * homogeneous controls, then A4.2 when `rational`): `ck[m]` holds
 * `dim − 1` numbers for a rational curve (its last coordinate the
 * weight), else `dim`.
 * @internal
 */
export function curveDerivs(c: HomCurve, t: number, n: number, rational = true): number[][] {
    const { degree: d, knots: k, hom, dim } = c;
    const count = hom.length / dim;
    const tc = Math.min(Math.max(t, k[d]), k[count]);
    const i = findSpan(k, count, d, tc);
    const N = dersBasis(k, i, d, tc, n);
    const Aw: number[][] = [];
    for (let m = 0; m <= n; m++) {
        const acc = new Array<number>(dim).fill(0);
        if (m <= d) {
            for (let j = 0; j <= d; j++) {
                const base = (i - d + j) * dim, b = N[m][j];
                for (let e = 0; e < dim; e++) acc[e] += hom[base + e] * b;
            }
        }
        Aw.push(acc);
    }
    if (!rational) return Aw;
    const out: number[][] = [];
    const sd = dim - 1;
    for (let m = 0; m <= n; m++) {
        const vv = Aw[m].slice(0, sd);
        for (let j = 1; j <= m; j++) {
            const c2 = binomial(m, j) * Aw[j][sd];
            for (let e = 0; e < sd; e++) vv[e] -= c2 * out[m - j][e];
        }
        const w = Aw[0][sd];
        out.push(vv.map((x) => x / w));
    }
    return out;
}

const BINOMIAL: number[][] = [[1]];

function binomial(n: number, k: number): number {
    for (let r = BINOMIAL.length; r <= n; r++) {
        const row = [1];
        for (let j = 1; j < r; j++) row.push(BINOMIAL[r - 1][j - 1] + BINOMIAL[r - 1][j]);
        row.push(1);
        BINOMIAL.push(row);
    }
    return BINOMIAL[n][k];
}

/**
 * Insert `t` into a curve `times` times (A5.1). Returns the new knots and
 * controls; the curve is unchanged as a curve. `times` is held to what
 * the degree allows (`degree − multiplicity`). `t` may be the right end
 * of an unclamped curve's domain (the knot after the last span).
 * @internal
 */
export function insertKnot(c: HomCurve, t: number, times: number): HomCurve {
    const { degree: p, knots: U, hom, dim } = c;
    const count = hom.length / dim;
    const k = findSpan(U, count, p, t);
    // `s`: the copies of `t` ending the span (A5.1's multiplicity). At the
    // right end of the domain of an unclamped curve `t` is the knot after
    // the span, `U[k + 1]`: its copies there count against the degree but
    // not in the formulas (the old single insertion's reading).
    let s = 0;
    while (s <= k && U[k - s] === t) s++;
    let after = 0;
    while (k + 1 + after < U.length && U[k + 1 + after] === t) after++;
    const r = Math.min(times, p - s - after);
    if (r <= 0) return c;
    const UQ = [...U.slice(0, k + 1), ...new Array<number>(r).fill(t), ...U.slice(k + 1)];
    const Q = new Float64Array((count + r) * dim);
    Q.set(hom.subarray(0, (k - p + 1) * dim), 0);
    Q.set(hom.subarray((k - s) * dim), (k - s + r) * dim);
    const R = new Float64Array((p - s + 1) * dim);
    R.set(hom.subarray((k - p) * dim, (k - s + 1) * dim));
    let L = 0;
    for (let j = 1; j <= r; j++) {
        L = k - p + j;
        for (let i = 0; i <= p - j - s; i++) {
            const den = U[i + k + 1] - U[L + i];
            const alpha = den === 0 ? 0 : (t - U[L + i]) / den;
            for (let e = 0; e < dim; e++) R[i * dim + e] = alpha * R[(i + 1) * dim + e] + (1 - alpha) * R[i * dim + e];
        }
        Q.set(R.subarray(0, dim), L * dim);
        Q.set(R.subarray((p - j - s) * dim, (p - j - s + 1) * dim), (k + r - j - s) * dim);
    }
    for (let i = L + 1; i < k - s; i++) Q.set(R.subarray((i - L) * dim, (i - L + 1) * dim), i * dim);
    return { degree: p, knots: UQ, hom: Q, dim };
}

/**
 * The curve's Bézier pieces (A5.6): every interior knot raised to
 * multiplicity `degree`, the controls cut into `degree + 1` blocks.
 * `pieces[b]` holds `(degree + 1) · dim` numbers; `breaks` the `b + 1`
 * knot values bounding them. Each insertion is the one {@link insertKnot}
 * would make, done in place on the piece being cut (the same products in
 * the same order as inserting the knots one at a time from the left, so
 * the controls agree with repeated insertion bit for bit).
 * @internal
 */
export function decomposeCurve(c: HomCurve): { pieces: Float64Array[]; breaks: number[] } {
    const { degree: p, knots: U, hom, dim } = c;
    const count = hom.length / dim;
    const m = count + p; // last knot index
    const pieces: Float64Array[] = [];
    const breaks = [U[p]];
    let a = p, b = p + 1;
    let Q: Float64Array = new Float64Array((p + 1) * dim);
    Q.set(hom.subarray(0, (p + 1) * dim));
    let next: Float64Array | null = null;
    const alphas = new Float64Array(p + 1);
    while (b < m) {
        const i = b;
        while (b < m && U[b + 1] === U[b]) b++;
        const mult = b - i + 1;
        next = b < m ? new Float64Array((p + 1) * dim) : null;
        if (mult < p) {
            const numer = U[b] - U[a];
            for (let j = p; j > mult; j--) {
                const den = U[a + j] - U[a];
                alphas[j - mult - 1] = den === 0 ? 0 : numer / den;
            }
            const r = p - mult;
            for (let j = 1; j <= r; j++) {
                const save = r - j, s = mult + j;
                for (let k = p; k >= s; k--) {
                    const al = alphas[k - s];
                    for (let e = 0; e < dim; e++) Q[k * dim + e] = al * Q[k * dim + e] + (1 - al) * Q[(k - 1) * dim + e];
                }
                if (next) next.set(Q.subarray(p * dim, (p + 1) * dim), save * dim);
            }
        }
        pieces.push(Q);
        breaks.push(U[b]);
        if (next) {
            for (let k = p - mult; k <= p; k++) next.set(hom.subarray((b - p + k) * dim, (b - p + k + 1) * dim), k * dim);
            Q = next;
            a = b;
            b++;
        }
    }
    return { pieces, breaks };
}

/**
 * The surface's rational Bézier patches: {@link decomposeCurve} along u
 * (each row of the net one control of dimension `4 · countV`), then along
 * v on each strip. `patches[i][j]` holds `(degreeU + 1)(degreeV + 1) · 4`
 * homogeneous numbers, row-major along u.
 * @internal
 */
export function decomposeSurface(s: HomSurface): { patches: Float64Array[][]; breaksU: number[]; breaksV: number[] } {
    const { degreeU: p, degreeV: q, countV, knotsU, knotsV, hom } = s;
    const rowDim = 4 * countV;
    const alongU = decomposeCurve({ degree: p, knots: knotsU, hom, dim: rowDim });
    const patches: Float64Array[][] = [];
    let breaksV: number[] = [];
    for (const strip of alongU.pieces) {
        // The strip as p + 1 rows of countV controls; cut each row along v.
        const rows = Array.from({ length: p + 1 }, (_, i) => decomposeCurve({
            degree: q, knots: knotsV, hom: strip.subarray(i * rowDim, (i + 1) * rowDim), dim: 4,
        }));
        breaksV = rows[0].breaks;
        const nPieces = rows[0].pieces.length;
        const out: Float64Array[] = [];
        for (let j = 0; j < nPieces; j++) {
            const patch = new Float64Array((p + 1) * (q + 1) * 4);
            for (let i = 0; i <= p; i++) patch.set(rows[i].pieces[j], i * (q + 1) * 4);
            out.push(patch);
        }
        patches.push(out);
    }
    return { patches, breaksU: alongU.breaks, breaksV };
}
