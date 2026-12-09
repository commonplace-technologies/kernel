/**
 * ADR-036 Phase 1 — Exact geometric predicates.
 *
 * Adaptive-precision implementations of the four canonical predicates
 * used by robust geometric algorithms:
 *
 *   - `orient2d(a, b, c)`   — signed area of triangle `abc`
 *   - `orient3d(a, b, c, d)` — signed volume of tetrahedron `abcd`
 *   - `incircle(a, b, c, d)` — `d` in/out the circumcircle of `abc`
 *   - `insphere(a, b, c, d, e)` — `e` in/out the circumsphere of `abcd`
 *
 * Each predicate first tries a fast double-precision approximation. A
 * statically-precomputed error bound (Shewchuk §4-5) tells us whether
 * the double-precision answer's sign is provably correct. If so, we
 * return it (the hot path). Otherwise we fall back to expansion
 * arithmetic via {@link ./ExactArithmetic.ts} and return the sign of
 * the (now exact) result.
 *
 * The error bound is itself computed in double precision, hence the
 * leading constants `(7 + 56·ε) · ε` etc. — the `ε` floor accounts for
 * the rounding error in the bound evaluation itself.
 *
 * Reference: Shewchuk 1997, §4 (orient2d, incircle) and §5 (orient3d,
 * insphere). The C reference implementation in `predicates.c` is the
 * checked port target; the TS here matches its structure operation-
 * for-operation for the static-error / adaptive split.
 *
 * @see {@link ./ExactArithmetic.ts}
 */

import type { Vector2, Vector3 } from './linear';
import {
    estimate,
    expansionDiff,
    expansionSum,
    scaleExpansion,
    twoDiff,
    twoProduct,
    twoTwoDiff,
} from './ExactArithmetic';
import { UNIT_ROUNDOFF } from './tolerances/basis';

/**
 * The exact sign of `(p − anchor) · normal`: which side of the plane
 * through `anchor` with normal `normal` the point `p` lies on, for the
 * plane exactly as its six doubles give it. `+1` on the `normal` side,
 * `−1` on the other, `0` on the plane.
 *
 * Each difference is split exactly (`twoDiff`), each product scaled
 * exactly (`scaleExpansion`), and the three summed as one expansion,
 * whose largest component carries the sign. Cheap enough for the rare
 * call: callers take the floating dot product's sign wherever its
 * rounding cannot reach zero, and ask this only where it can (BSP
 * plane classification).
 * @internal
 */
export function planeSide(p: Vector3, anchor: Vector3, normal: Vector3): -1 | 0 | 1 {
    const term = (pc: number, ac: number, nc: number): number[] => {
        const [lo, hi] = twoDiff(pc, ac);
        return scaleExpansion(lo === 0 ? [hi] : [lo, hi], nc);
    };
    const sum = expansionSum(
        expansionSum(term(p.x, anchor.x, normal.x), term(p.y, anchor.y, normal.y)),
        term(p.z, anchor.z, normal.z),
    );
    // Increasing magnitude, non-overlapping: the last non-zero component's sign is the sum's.
    for (let i = sum.length - 1; i >= 0; i--) if (sum[i] !== 0) return sum[i] > 0 ? 1 : -1;
    return 0;
}

/**
 * A plane point by its two coordinates: a `three` `Vector2`, or any
 * `{ x, y }` (the planar arrangement's points).
 * @internal
 */
export interface Point2 {
    readonly x: number;
    readonly y: number;
}

// ─── Machine constants ──────────────────────────────────────────────

/**
 * Machine epsilon for IEEE-754 double — `2^-53 ≈ 1.1102e-16`.
 *
 * Defined as the smallest positive `ε` such that `1 + ε !== 1` in
 * round-to-nearest IEEE-754 arithmetic, divided by two (i.e. the
 * unit roundoff). This is `Number.EPSILON / 2` in JavaScript, and the
 * basis's `UNIT_ROUNDOFF` to the bit: Shewchuk's error bounds are
 * derived with this exact value.
 */
const EPSILON = UNIT_ROUNDOFF;

/**
 * Static error bound for `orient2d`. Shewchuk §4.3, formula (3).
 *
 * The bound is `(3 + 16·ε) · ε ≈ 3.33e-16`, multiplied at runtime by
 * the L1-style permanent of the input's magnitudes.
 */
/**
 * Shewchuk's `resulterrbound`: the relative error of a value summed from
 * an exact expansion plus a first-order correction (the stage-C test of
 * every adaptive predicate multiplies `|det|` by it).
 */
const RESULT_ERROR_BOUND = (3 + 8 * EPSILON) * EPSILON;

const ORIENT2D_ERROR_A = (3 + 16 * EPSILON) * EPSILON;
const ORIENT2D_ERROR_B = (2 + 12 * EPSILON) * EPSILON;
const ORIENT2D_ERROR_C = (9 + 64 * EPSILON) * EPSILON * EPSILON;

const ORIENT3D_ERROR_A = (7 + 56 * EPSILON) * EPSILON;
const ORIENT3D_ERROR_B = (3 + 28 * EPSILON) * EPSILON;
const ORIENT3D_ERROR_C = (26 + 288 * EPSILON) * EPSILON * EPSILON;

const INCIRCLE_ERROR_A = (10 + 96 * EPSILON) * EPSILON;
const INCIRCLE_ERROR_B = (4 + 48 * EPSILON) * EPSILON;
const INCIRCLE_ERROR_C = (44 + 576 * EPSILON) * EPSILON * EPSILON;

const INSPHERE_ERROR_A = (16 + 224 * EPSILON) * EPSILON;
const INSPHERE_ERROR_B = (5 + 72 * EPSILON) * EPSILON;
// The `C`-level error bound for `insphere` (Shewchuk §5.4) is not
// used: this implementation falls back from `B` (adaptive expansion)
// directly to the fully-exact computation rather than refining
// through a tail-correction step like `orient3d` does. Adding the
// `C`-level bound would gain a constant-factor speedup on the
// near-degenerate path; it is omitted here because the rare-event
// frequency on real BSP-Boolean workloads doesn't justify the
// implementation cost of hand-unrolling the tail-correction formula.

// ─── orient2d ───────────────────────────────────────────────────────

/**
 * Sign of the signed area of triangle `abc` in 2D.
 *
 *   Positive → `abc` is CCW (counter-clockwise)
 *   Negative → `abc` is CW
 *   Exactly 0 → `a`, `b`, `c` collinear
 *
 * Exact under adaptive precision: a return of exactly `0` means the
 * three points are *truly* collinear in real arithmetic, not merely
 * close to collinear. This is the key property the BSP-tree Booleans
 * in Phase 2+ of ADR-036 will depend on.
 *
 * Implementation: fast double-precision determinant
 *
 *   det = (a.x - c.x)(b.y - c.y) - (a.y - c.y)(b.x - c.x)
 *
 * with an error bound. If the bound proves the sign, return; else
 * fall back to expansion arithmetic.
 * @internal
 */
export function orient2d(a: Point2, b: Point2, c: Point2): number {
    return orient2dXY(a.x, a.y, b.x, b.y, c.x, c.y);
}

/**
 * {@link orient2d} on bare coordinates, for a caller that reads them out
 * of tuples or drops an axis of 3D points (`PointInLoop2D`) and cannot
 * afford a `{ x, y }` per call.
 * @internal
 */
export function orient2dXY(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
    const acx = ax - cx;
    const bcx = bx - cx;
    const acy = ay - cy;
    const bcy = by - cy;
    const detLeft = acx * bcy;
    const detRight = acy * bcx;
    const det = detLeft - detRight;

    // L1-norm of the two product terms — the geometric scale factor
    // that the error bound is multiplied by.
    let detSum: number;
    if (detLeft > 0) {
        if (detRight <= 0) return det;
        detSum = detLeft + detRight;
    } else if (detLeft < 0) {
        if (detRight >= 0) return det;
        detSum = -detLeft - detRight;
    } else {
        return det;
    }

    const errBound = ORIENT2D_ERROR_A * detSum;
    if (det >= errBound || -det >= errBound) return det;

    // Fast path failed — full adaptive evaluation in expansion arithmetic.
    return orient2dAdapt(ax, ay, bx, by, cx, cy, detSum);
}

/**
 * Adaptive-precision fallback for {@link orient2d}.
 *
 * Computes `(a.x - c.x)(b.y - c.y) - (a.y - c.y)(b.x - c.x)` as a
 * sum of four 2-component expansions, refining as long as the
 * running approximation is within its remaining error bound.
 */
function orient2dAdapt(
    ax: number, ay: number, bx: number, by: number, cx: number, cy: number, detSum: number,
): number {
    const acx = ax - cx;
    const bcx = bx - cx;
    const acy = ay - cy;
    const bcy = by - cy;

    const [detLeftErr, detLeft] = twoProduct(acx, bcy);
    const [detRightErr, detRight] = twoProduct(acy, bcx);

    // 4-component expansion of (acx*bcy - acy*bcx).
    const B = twoTwoDiff(detLeft, detLeftErr, detRight, detRightErr);
    let det = estimate(B);
    let errBound = ORIENT2D_ERROR_B * detSum;
    if (det >= errBound || -det >= errBound) return det;

    // Compute the tails of the coordinate differences. The "head" of
    // each difference is the rounded value already in `acx`/`bcx`/etc.,
    // so we only need the tail (the residual lost to rounding) here.
    const [acxTail] = twoDiff(ax, cx);
    const [bcxTail] = twoDiff(bx, cx);
    const [acyTail] = twoDiff(ay, cy);
    const [bcyTail] = twoDiff(by, cy);

    if (acxTail === 0 && acyTail === 0 && bcxTail === 0 && bcyTail === 0) {
        return det;
    }

    // Refinement: add the cross terms involving the diff tails. Each
    // contributes a 2-component expansion to det.
    errBound = ORIENT2D_ERROR_C * detSum + RESULT_ERROR_BOUND * Math.abs(det);
    det += acx * bcyTail + bcy * acxTail - (acy * bcxTail + bcx * acyTail);
    if (det >= errBound || -det >= errBound) return det;

    // Full exact evaluation: build expansions for each cross product
    // and sum them. (Slow path, rarely taken in practice.)
    const s1 = twoProduct(acxTail, bcy);
    const s2 = twoProduct(acx, bcyTail);
    const s3 = twoProduct(acxTail, bcyTail);
    const t1 = twoProduct(acyTail, bcx);
    const t2 = twoProduct(acy, bcxTail);
    const t3 = twoProduct(acyTail, bcxTail);

    const sExpansion = expansionSum(
        expansionSum([s1[0], s1[1]], [s2[0], s2[1]]),
        [s3[0], s3[1]],
    );
    const tExpansion = expansionSum(
        expansionSum([t1[0], t1[1]], [t2[0], t2[1]]),
        [t3[0], t3[1]],
    );
    const correction = expansionDiff(sExpansion, tExpansion);
    const finalExp = expansionSum(B, correction);
    // The sign of a non-overlapping expansion equals the sign of its
    // largest-magnitude component (which is the last one since the
    // expansion is kept in increasing-magnitude order). Summing the
    // whole expansion gives a double whose sign equals that of the
    // true value — that's what {@link estimate} delivers.
    return estimate(finalExp);
}

// ─── orient3d ───────────────────────────────────────────────────────

/**
 * Sign of the signed volume of tetrahedron `abcd` in 3D.
 *
 *   Positive → `d` is above the plane through `abc` (RH rule on `abc`)
 *   Negative → `d` is below
 *   Exactly 0 → all four points coplanar
 *
 * The sign convention follows the **right-hand rule on `abc`**: the
 * outward normal of triangle `abc` is `(b-a) × (c-a)`, and `d` is
 * "above" the plane when `(d-a) · ((b-a) × (c-a)) > 0`. This is the
 * sign returned by this function.
 *
 * Note: this is the opposite of Shewchuk's `orient3d` convention
 * (which considers `d` to be "above" `abc` when `abc` appears CCW
 * viewed from `d`, equivalent to the sign of `det[a-d; b-d; c-d]`).
 * We negate so the function matches the standard "outward-normal"
 * convention used elsewhere in the kernel (e.g. half-edge face
 * orientation, ADR-002).
 *
 * Determinant — note the row order matches `(b-a) · cross etc.`:
 *
 *   sign[ (d-a) · ((b-a) × (c-a)) ]
 *     = -sign[ det |a-d; b-d; c-d| ]   ← Shewchuk's form, negated
 * @internal
 */
export function orient3d(a: Vector3, b: Vector3, c: Vector3, d: Vector3): number {
    const adx = a.x - d.x;
    const bdx = b.x - d.x;
    const cdx = c.x - d.x;
    const ady = a.y - d.y;
    const bdy = b.y - d.y;
    const cdy = c.y - d.y;
    const adz = a.z - d.z;
    const bdz = b.z - d.z;
    const cdz = c.z - d.z;

    const bdxcdy = bdx * cdy;
    const cdxbdy = cdx * bdy;
    const cdxady = cdx * ady;
    const adxcdy = adx * cdy;
    const adxbdy = adx * bdy;
    const bdxady = bdx * ady;

    // Shewchuk's `orient3d` form. Negated below to convert to the
    // kernel's outward-normal sign convention.
    const detShewchuk =
        adz * (bdxcdy - cdxbdy) +
        bdz * (cdxady - adxcdy) +
        cdz * (adxbdy - bdxady);

    const permanent =
        (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * Math.abs(adz) +
        (Math.abs(cdxady) + Math.abs(adxcdy)) * Math.abs(bdz) +
        (Math.abs(adxbdy) + Math.abs(bdxady)) * Math.abs(cdz);

    const errBound = ORIENT3D_ERROR_A * permanent;
    if (detShewchuk > errBound || -detShewchuk > errBound) return -detShewchuk;

    return -orient3dAdapt(a, b, c, d, permanent);
}

/**
 * Adaptive fallback for {@link orient3d}.
 *
 * Computes the determinant as a sum of three terms `adz · (bdx·cdy −
 * cdx·bdy)` + ... ; each parenthesized difference is a 4-component
 * expansion, scaled by `adz` / `bdz` / `cdz` and summed.
 */
function orient3dAdapt(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    d: Vector3,
    permanent: number,
): number {
    const adx = a.x - d.x;
    const bdx = b.x - d.x;
    const cdx = c.x - d.x;
    const ady = a.y - d.y;
    const bdy = b.y - d.y;
    const cdy = c.y - d.y;
    const adz = a.z - d.z;
    const bdz = b.z - d.z;
    const cdz = c.z - d.z;

    // Compute (bdx*cdy - cdx*bdy) as a 4-component expansion bc.
    const [bdxcdyErr, bdxcdy] = twoProduct(bdx, cdy);
    const [cdxbdyErr, cdxbdy] = twoProduct(cdx, bdy);
    const bc = twoTwoDiff(bdxcdy, bdxcdyErr, cdxbdy, cdxbdyErr);

    // Same for (cdx*ady - adx*cdy) and (adx*bdy - bdx*ady).
    const [cdxadyErr, cdxady] = twoProduct(cdx, ady);
    const [adxcdyErr, adxcdy] = twoProduct(adx, cdy);
    const ca = twoTwoDiff(cdxady, cdxadyErr, adxcdy, adxcdyErr);

    const [adxbdyErr, adxbdy] = twoProduct(adx, bdy);
    const [bdxadyErr, bdxady] = twoProduct(bdx, ady);
    const ab = twoTwoDiff(adxbdy, adxbdyErr, bdxady, bdxadyErr);

    // Scale each 4-expansion by the corresponding z difference.
    const adetBc = scaleExpansion(bc, adz);
    const bdetCa = scaleExpansion(ca, bdz);
    const cdetAb = scaleExpansion(ab, cdz);

    const sumAB = expansionSum(adetBc, bdetCa);
    const finalExp = expansionSum(sumAB, cdetAb);

    let det = estimate(finalExp);
    const errBound = ORIENT3D_ERROR_B * permanent;
    if (det >= errBound || -det >= errBound) return det;

    // Tail-refinement step: add the contribution of the diff tails
    // (the parts of `a.x - d.x` etc. lost to FP rounding).
    const [adxTail] = twoDiff(a.x, d.x);
    const [bdxTail] = twoDiff(b.x, d.x);
    const [cdxTail] = twoDiff(c.x, d.x);
    const [adyTail] = twoDiff(a.y, d.y);
    const [bdyTail] = twoDiff(b.y, d.y);
    const [cdyTail] = twoDiff(c.y, d.y);
    const [adzTail] = twoDiff(a.z, d.z);
    const [bdzTail] = twoDiff(b.z, d.z);
    const [cdzTail] = twoDiff(c.z, d.z);

    if (
        adxTail === 0 && bdxTail === 0 && cdxTail === 0 &&
        adyTail === 0 && bdyTail === 0 && cdyTail === 0 &&
        adzTail === 0 && bdzTail === 0 && cdzTail === 0
    ) {
        return det;
    }

    const c2 = ORIENT3D_ERROR_C * permanent + RESULT_ERROR_BOUND * Math.abs(det);
    det +=
        adz *
            (bdx * cdyTail +
                cdy * bdxTail -
                (bdy * cdxTail + cdx * bdyTail)) +
        adzTail * (bdx * cdy - bdy * cdx) +
        bdz *
            (cdx * adyTail +
                ady * cdxTail -
                (cdy * adxTail + adx * cdyTail)) +
        bdzTail * (cdx * ady - cdy * adx) +
        cdz *
            (adx * bdyTail +
                bdy * adxTail -
                (ady * bdxTail + bdx * adyTail)) +
        cdzTail * (adx * bdy - ady * bdx);
    if (det >= c2 || -det >= c2) return det;

    // Full exact evaluation. Build the full expansion of the
    // determinant including every tail-product correction.
    return orient3dExact(
        adx, bdx, cdx, ady, bdy, cdy, adz, bdz, cdz,
        adxTail, bdxTail, cdxTail,
        adyTail, bdyTail, cdyTail,
        adzTail, bdzTail, cdzTail,
    );
}

/**
 * Fully-exact `orient3d` fallback — invoked only when both the
 * static error bound and the tail-refinement bound fail. Sums every
 * cross-product expansion (heads × heads, heads × tails, tails ×
 * tails, scaled by z heads and tails) into one big expansion.
 */
function orient3dExact(
    adx: number, bdx: number, cdx: number,
    ady: number, bdy: number, cdy: number,
    adz: number, bdz: number, cdz: number,
    adxT: number, bdxT: number, cdxT: number,
    adyT: number, bdyT: number, cdyT: number,
    adzT: number, bdzT: number, cdzT: number,
): number {
    // Build full 2-component representations [head, tail] for each
    // coordinate difference, then form the determinant exactly as a
    // sum of scaled expansions.
    const ax = [adxT, adx];
    const bx = [bdxT, bdx];
    const cx = [cdxT, cdx];
    const ay = [adyT, ady];
    const by = [bdyT, bdy];
    const cy = [cdyT, cdy];
    const az = [adzT, adz];
    const bz = [bdzT, bdz];
    const cz = [cdzT, cdz];

    // (bx * cy - cx * by)
    const bx_cy = multiplyExpansions(bx, cy);
    const cx_by = multiplyExpansions(cx, by);
    const bcDiff = expansionDiff(bx_cy, cx_by);
    const adetBc = multiplyExpansions(az, bcDiff);

    // (cx * ay - ax * cy)
    const cx_ay = multiplyExpansions(cx, ay);
    const ax_cy = multiplyExpansions(ax, cy);
    const caDiff = expansionDiff(cx_ay, ax_cy);
    const bdetCa = multiplyExpansions(bz, caDiff);

    // (ax * by - bx * ay)
    const ax_by = multiplyExpansions(ax, by);
    const bx_ay = multiplyExpansions(bx, ay);
    const abDiff = expansionDiff(ax_by, bx_ay);
    const cdetAb = multiplyExpansions(cz, abDiff);

    const finalExp = expansionSum(expansionSum(adetBc, bdetCa), cdetAb);
    return estimate(finalExp);
}

/**
 * Negate every component of an expansion in place-of-a-fresh-array.
 * Used by the slow-path predicate evaluations as a clean alternative
 * to `expansionDiff([], e)`.
 */
function negateExpansion(e: readonly number[]): number[] {
    const out: number[] = new Array(e.length);
    for (let i = 0; i < e.length; i++) out[i] = -e[i];
    return out;
}

/**
 * Multiply two expansions component-wise via repeated scaling.
 *
 * Used by the fully-exact `orient3d` / `incircle` / `insphere`
 * fallbacks. Complexity `O(|e| · |f|)` — slow but rarely invoked.
 */
function multiplyExpansions(e: readonly number[], f: readonly number[]): number[] {
    if (e.length === 0 || f.length === 0) return [];
    let result: number[] = [];
    for (let i = 0; i < f.length; i++) {
        const scaled = scaleExpansion(e, f[i]);
        result = expansionSum(result, scaled);
    }
    return result;
}

/** `Σ xᵢ²` as an exact expansion (each square by `twoProduct`). */
function sumOfSquares(...xs: number[]): number[] {
    let out: number[] = [];
    for (const x of xs) out = expansionSum(out, twoProduct(x, x));
    return out;
}

// ─── incircle ───────────────────────────────────────────────────────

/**
 * Sign of `d`'s position relative to the circumcircle of triangle
 * `abc` in 2D.
 *
 *   Positive → `d` strictly inside circle (when `abc` is CCW)
 *   Negative → `d` strictly outside
 *   Exactly 0 → `d` on the circle
 *
 * If `abc` is *CW*, the sign convention flips.
 *
 * Computed as the 4×4 lifting determinant:
 *
 *   det |a.x-d.x  a.y-d.y  (a.x-d.x)²+(a.y-d.y)²|
 *       |b.x-d.x  b.y-d.y  (b.x-d.x)²+(b.y-d.y)²|
 *       |c.x-d.x  c.y-d.y  (c.x-d.x)²+(c.y-d.y)²|
 * @internal
 */
export function incircle(a: Vector2, b: Vector2, c: Vector2, d: Vector2): number {
    const adx = a.x - d.x;
    const bdx = b.x - d.x;
    const cdx = c.x - d.x;
    const ady = a.y - d.y;
    const bdy = b.y - d.y;
    const cdy = c.y - d.y;

    const bdxcdy = bdx * cdy;
    const cdxbdy = cdx * bdy;
    const alift = adx * adx + ady * ady;

    const cdxady = cdx * ady;
    const adxcdy = adx * cdy;
    const blift = bdx * bdx + bdy * bdy;

    const adxbdy = adx * bdy;
    const bdxady = bdx * ady;
    const clift = cdx * cdx + cdy * cdy;

    const det =
        alift * (bdxcdy - cdxbdy) +
        blift * (cdxady - adxcdy) +
        clift * (adxbdy - bdxady);

    const permanent =
        (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * alift +
        (Math.abs(cdxady) + Math.abs(adxcdy)) * blift +
        (Math.abs(adxbdy) + Math.abs(bdxady)) * clift;

    const errBound = INCIRCLE_ERROR_A * permanent;
    if (det > errBound || -det > errBound) return det;

    return incircleAdapt(a, b, c, d, permanent);
}

/**
 * Adaptive fallback for {@link incircle}. The structure mirrors the
 * `orient3d` adaptive path: build 4-component expansions for each
 * 2x2 minor, scale by the lifted squared lengths, and sum.
 */
function incircleAdapt(
    a: Vector2,
    b: Vector2,
    c: Vector2,
    d: Vector2,
    permanent: number,
): number {
    const adx = a.x - d.x;
    const bdx = b.x - d.x;
    const cdx = c.x - d.x;
    const ady = a.y - d.y;
    const bdy = b.y - d.y;
    const cdy = c.y - d.y;

    // (bdx*cdy - cdx*bdy) as a 4-component expansion.
    const [bdxcdyErr, bdxcdy] = twoProduct(bdx, cdy);
    const [cdxbdyErr, cdxbdy] = twoProduct(cdx, bdy);
    const bc = twoTwoDiff(bdxcdy, bdxcdyErr, cdxbdy, cdxbdyErr);

    const [cdxadyErr, cdxady] = twoProduct(cdx, ady);
    const [adxcdyErr, adxcdy] = twoProduct(adx, cdy);
    const ca = twoTwoDiff(cdxady, cdxadyErr, adxcdy, adxcdyErr);

    const [adxbdyErr, adxbdy] = twoProduct(adx, bdy);
    const [bdxadyErr, bdxady] = twoProduct(bdx, ady);
    const ab = twoTwoDiff(adxbdy, adxbdyErr, bdxady, bdxadyErr);

    // Lifted squared lengths, exact: with them rounded, the sum below is
    // not the determinant of the rounded differences, and neither the
    // bound nor the zero-tail return after it holds (a wrong sign within
    // a few ulps of the circle, found against Wolfram; see
    // `oracle/ExactPredicates.wolfram.test.ts`).
    const alift = sumOfSquares(adx, ady);
    const blift = sumOfSquares(bdx, bdy);
    const clift = sumOfSquares(cdx, cdy);

    const adetBc = multiplyExpansions(bc, alift);
    const bdetCa = multiplyExpansions(ca, blift);
    const cdetAb = multiplyExpansions(ab, clift);

    const finalExp = expansionSum(expansionSum(adetBc, bdetCa), cdetAb);
    let det = estimate(finalExp);
    const errBound = INCIRCLE_ERROR_B * permanent;
    if (det >= errBound || -det >= errBound) return det;

    // Tail-correction step.
    const [adxTail] = twoDiff(a.x, d.x);
    const [bdxTail] = twoDiff(b.x, d.x);
    const [cdxTail] = twoDiff(c.x, d.x);
    const [adyTail] = twoDiff(a.y, d.y);
    const [bdyTail] = twoDiff(b.y, d.y);
    const [cdyTail] = twoDiff(c.y, d.y);

    if (
        adxTail === 0 && bdxTail === 0 && cdxTail === 0 &&
        adyTail === 0 && bdyTail === 0 && cdyTail === 0
    ) {
        return det;
    }

    const errBound2 = INCIRCLE_ERROR_C * permanent + RESULT_ERROR_BOUND * Math.abs(det);
    det +=
        (adx * adx + ady * ady) *
            (bdx * cdyTail + cdy * bdxTail - (bdy * cdxTail + cdx * bdyTail)) +
        2 * (adx * adxTail + ady * adyTail) * (bdx * cdy - bdy * cdx) +
        (bdx * bdx + bdy * bdy) *
            (cdx * adyTail + ady * cdxTail - (cdy * adxTail + adx * cdyTail)) +
        2 * (bdx * bdxTail + bdy * bdyTail) * (cdx * ady - cdy * adx) +
        (cdx * cdx + cdy * cdy) *
            (adx * bdyTail + bdy * adxTail - (ady * bdxTail + bdx * adyTail)) +
        2 * (cdx * cdxTail + cdy * cdyTail) * (adx * bdy - ady * bdx);
    if (det >= errBound2 || -det >= errBound2) return det;

    return incircleExact(
        adx, bdx, cdx, ady, bdy, cdy,
        adxTail, bdxTail, cdxTail, adyTail, bdyTail, cdyTail,
    );
}

/**
 * Fully-exact `incircle` — invoked only when both error bounds fail.
 *
 * Builds the lifted squared lengths as exact expansions:
 * `(adx_head + adx_tail)² + (ady_head + ady_tail)²` = an 8-component
 * expansion. Then computes the determinant entirely in expansion
 * arithmetic.
 */
function incircleExact(
    adx: number, bdx: number, cdx: number,
    ady: number, bdy: number, cdy: number,
    adxT: number, bdxT: number, cdxT: number,
    adyT: number, bdyT: number, cdyT: number,
): number {
    const ax = [adxT, adx];
    const bx = [bdxT, bdx];
    const cx = [cdxT, cdx];
    const ay = [adyT, ady];
    const by = [bdyT, bdy];
    const cy = [cdyT, cdy];

    // (bx * cy - cx * by)
    const bx_cy = multiplyExpansions(bx, cy);
    const cx_by = multiplyExpansions(cx, by);
    const bcDiff = expansionDiff(bx_cy, cx_by);

    const cx_ay = multiplyExpansions(cx, ay);
    const ax_cy = multiplyExpansions(ax, cy);
    const caDiff = expansionDiff(cx_ay, ax_cy);

    const ax_by = multiplyExpansions(ax, by);
    const bx_ay = multiplyExpansions(bx, ay);
    const abDiff = expansionDiff(ax_by, bx_ay);

    // Lifted squared lengths as expansions.
    const ax2 = multiplyExpansions(ax, ax);
    const ay2 = multiplyExpansions(ay, ay);
    const alift = expansionSum(ax2, ay2);

    const bx2 = multiplyExpansions(bx, bx);
    const by2 = multiplyExpansions(by, by);
    const blift = expansionSum(bx2, by2);

    const cx2 = multiplyExpansions(cx, cx);
    const cy2 = multiplyExpansions(cy, cy);
    const clift = expansionSum(cx2, cy2);

    const adet = multiplyExpansions(alift, bcDiff);
    const bdet = multiplyExpansions(blift, caDiff);
    const cdet = multiplyExpansions(clift, abDiff);

    const finalExp = expansionSum(expansionSum(adet, bdet), cdet);
    return estimate(finalExp);
}

// ─── insphere ───────────────────────────────────────────────────────

/**
 * Sign of `e`'s position relative to the circumsphere of tetrahedron
 * `abcd` in 3D.
 *
 *   Positive → `e` strictly inside sphere (when `orient3d(a,b,c,d) > 0`)
 *   Negative → `e` strictly outside
 *   Exactly 0 → `e` on the sphere
 *
 * If `orient3d(a,b,c,d) < 0`, the sign convention flips.
 *
 * Computed as the 5×5 lifting determinant:
 *
 *   det |a.x-e.x  a.y-e.y  a.z-e.z  Σᵢ(aᵢ-eᵢ)²|
 *       |b.x-e.x  b.y-e.y  b.z-e.z  Σᵢ(bᵢ-eᵢ)²|
 *       |c.x-e.x  c.y-e.y  c.z-e.z  Σᵢ(cᵢ-eᵢ)²|
 *       |d.x-e.x  d.y-e.y  d.z-e.z  Σᵢ(dᵢ-eᵢ)²|
 * @internal
 */
export function insphere(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    d: Vector3,
    e: Vector3,
): number {
    const aex = a.x - e.x, aey = a.y - e.y, aez = a.z - e.z;
    const bex = b.x - e.x, bey = b.y - e.y, bez = b.z - e.z;
    const cex = c.x - e.x, cey = c.y - e.y, cez = c.z - e.z;
    const dex = d.x - e.x, dey = d.y - e.y, dez = d.z - e.z;

    const aexbey = aex * bey, bexaey = bex * aey;
    const ab = aexbey - bexaey;
    const bexcey = bex * cey, cexbey = cex * bey;
    const bc = bexcey - cexbey;
    const cexdey = cex * dey, dexcey = dex * cey;
    const cd = cexdey - dexcey;
    const dexaey = dex * aey, aexdey = aex * dey;
    const da = dexaey - aexdey;

    const aexcey = aex * cey, cexaey = cex * aey;
    const ac = aexcey - cexaey;
    const bexdey = bex * dey, dexbey = dex * bey;
    const bd = bexdey - dexbey;

    const abc = aez * bc - bez * ac + cez * ab;
    const bcd = bez * cd - cez * bd + dez * bc;
    const cda = cez * da + dez * ac + aez * cd;
    const dab = dez * ab + aez * bd + bez * da;

    const alift = aex * aex + aey * aey + aez * aez;
    const blift = bex * bex + bey * bey + bez * bez;
    const clift = cex * cex + cey * cey + cez * cez;
    const dlift = dex * dex + dey * dey + dez * dez;

    const det = (dlift * abc - clift * dab) + (blift * cda - alift * bcd);

    const aezAbs = Math.abs(aez);
    const bezAbs = Math.abs(bez);
    const cezAbs = Math.abs(cez);
    const dezAbs = Math.abs(dez);

    const aezbezAbs = aezAbs + bezAbs;
    const bezcezAbs = bezAbs + cezAbs;
    const cezdezAbs = cezAbs + dezAbs;
    const dezaezAbs = dezAbs + aezAbs;
    const aezcezAbs = aezAbs + cezAbs;
    const bezdezAbs = bezAbs + dezAbs;

    const permanent =
        ((Math.abs(bexcey) + Math.abs(cexbey)) * dezaezAbs +
            (Math.abs(cexdey) + Math.abs(dexcey)) * aezbezAbs +
            (Math.abs(bexdey) + Math.abs(dexbey)) * aezcezAbs) *
            alift +
        ((Math.abs(cexdey) + Math.abs(dexcey)) * aezbezAbs +
            (Math.abs(dexaey) + Math.abs(aexdey)) * cezAbs +
            (Math.abs(aexcey) + Math.abs(cexaey)) * bezdezAbs) *
            blift +
        ((Math.abs(dexaey) + Math.abs(aexdey)) * bezcezAbs +
            (Math.abs(aexbey) + Math.abs(bexaey)) * cezdezAbs +
            (Math.abs(bexdey) + Math.abs(dexbey)) * aezcezAbs) *
            clift +
        ((Math.abs(aexbey) + Math.abs(bexaey)) * cezdezAbs +
            (Math.abs(bexcey) + Math.abs(cexbey)) * dezaezAbs +
            (Math.abs(aexcey) + Math.abs(cexaey)) * bezdezAbs) *
            dlift;

    const errBound = INSPHERE_ERROR_A * permanent;
    // Sign flip mirrors the `orient3d` convention switch above:
    // Shewchuk's `insphere > 0` ↔ "inside, assuming Shewchuk-orient3d
    // is positive". Our `orient3d` flipped the sign convention, so we
    // mirror the flip here to keep "insphere > 0 ↔ e inside the sphere
    // when this kernel's `orient3d(a,b,c,d)` is positive".
    if (det > errBound || -det > errBound) return -det;

    return -insphereAdapt(a, b, c, d, e, permanent);
}

/**
 * Adaptive `insphere` fallback. Falls all the way through to the
 * fully-exact computation if the static-error and tail-refinement
 * bounds both fail.
 *
 * The structure parallels `incircleAdapt`/`incircleExact` but with
 * one extra dimension: the determinant is the sum of four 4×4
 * sub-determinants, each scaled by a lifted squared length.
 */
function insphereAdapt(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    d: Vector3,
    e: Vector3,
    permanent: number,
): number {
    // For the adaptive path, we re-evaluate the determinant by
    // computing each minor as a 4-component expansion, scaling, and
    // summing. The static-error bound is the slack.
    const aex = a.x - e.x, aey = a.y - e.y, aez = a.z - e.z;
    const bex = b.x - e.x, bey = b.y - e.y, bez = b.z - e.z;
    const cex = c.x - e.x, cey = c.y - e.y, cez = c.z - e.z;
    const dex = d.x - e.x, dey = d.y - e.y, dez = d.z - e.z;

    // 4-component expansion for each 2×2 minor in the xy-plane.
    const [abErr, ab] = twoProduct(aex, bey);
    const [baErr, ba] = twoProduct(bex, aey);
    const abMinor = twoTwoDiff(ab, abErr, ba, baErr);

    const [bcErr, bc] = twoProduct(bex, cey);
    const [cbErr, cb] = twoProduct(cex, bey);
    const bcMinor = twoTwoDiff(bc, bcErr, cb, cbErr);

    const [cdErr, cd] = twoProduct(cex, dey);
    const [dcErr, dc] = twoProduct(dex, cey);
    const cdMinor = twoTwoDiff(cd, cdErr, dc, dcErr);

    const [daErr, da] = twoProduct(dex, aey);
    const [adErr, ad] = twoProduct(aex, dey);
    const daMinor = twoTwoDiff(da, daErr, ad, adErr);

    const [acErr, ac] = twoProduct(aex, cey);
    const [caErr, ca] = twoProduct(cex, aey);
    const acMinor = twoTwoDiff(ac, acErr, ca, caErr);

    const [bdErr, bd] = twoProduct(bex, dey);
    const [dbErr, db] = twoProduct(dex, bey);
    const bdMinor = twoTwoDiff(bd, bdErr, db, dbErr);

    // 3×3 minors (each a sum of three scaled 4-expansions).
    const negAc = scaleExpansion(acMinor, -bez);
    const abcMinor = expansionSum(
        expansionSum(scaleExpansion(bcMinor, aez), negAc),
        scaleExpansion(abMinor, cez),
    );
    const bcdMinor = expansionSum(
        expansionSum(scaleExpansion(cdMinor, bez), scaleExpansion(bdMinor, -cez)),
        scaleExpansion(bcMinor, dez),
    );
    const cdaMinor = expansionSum(
        expansionSum(scaleExpansion(daMinor, cez), scaleExpansion(acMinor, dez)),
        scaleExpansion(cdMinor, aez),
    );
    const dabMinor = expansionSum(
        expansionSum(scaleExpansion(abMinor, dez), scaleExpansion(bdMinor, aez)),
        scaleExpansion(daMinor, bez),
    );

    // Lifted squared lengths, exact (as in `incircleAdapt`: rounded, they
    // break the bound and the zero-tail return below).
    const alift = sumOfSquares(aex, aey, aez);
    const blift = sumOfSquares(bex, bey, bez);
    const clift = sumOfSquares(cex, cey, cez);
    const dlift = sumOfSquares(dex, dey, dez);

    const adet = negateExpansion(multiplyExpansions(bcdMinor, alift));
    const bdet = multiplyExpansions(cdaMinor, blift);
    const cdet = negateExpansion(multiplyExpansions(dabMinor, clift));
    const ddet = multiplyExpansions(abcMinor, dlift);

    const finalExp = expansionSum(expansionSum(adet, bdet), expansionSum(cdet, ddet));
    const det = estimate(finalExp);
    const errBound = INSPHERE_ERROR_B * permanent;
    if (det >= errBound || -det >= errBound) return det;

    // Coordinate-difference tails.
    const [aexT] = twoDiff(a.x, e.x);
    const [aeyT] = twoDiff(a.y, e.y);
    const [aezT] = twoDiff(a.z, e.z);
    const [bexT] = twoDiff(b.x, e.x);
    const [beyT] = twoDiff(b.y, e.y);
    const [bezT] = twoDiff(b.z, e.z);
    const [cexT] = twoDiff(c.x, e.x);
    const [ceyT] = twoDiff(c.y, e.y);
    const [cezT] = twoDiff(c.z, e.z);
    const [dexT] = twoDiff(d.x, e.x);
    const [deyT] = twoDiff(d.y, e.y);
    const [dezT] = twoDiff(d.z, e.z);

    const allTailsZero =
        aexT === 0 && aeyT === 0 && aezT === 0 &&
        bexT === 0 && beyT === 0 && bezT === 0 &&
        cexT === 0 && ceyT === 0 && cezT === 0 &&
        dexT === 0 && deyT === 0 && dezT === 0;

    if (allTailsZero) return det;

    // Tail correction. The C reference is several hundred lines of
    // hand-unrolled multiplication; we use the explicit `*Exact`
    // path to handle this rather than encoding the unrolled formula
    // here. The trade-off is a slightly larger constant factor on
    // the slow path; the fast and adaptive paths above still cover
    // the overwhelming majority of inputs.
    return insphereExact(
        aex, aey, aez, bex, bey, bez, cex, cey, cez, dex, dey, dez,
        aexT, aeyT, aezT, bexT, beyT, bezT, cexT, ceyT, cezT, dexT, deyT, dezT,
    );
}

/**
 * Fully-exact `insphere` fallback.
 *
 * Builds every coordinate difference as a 2-component expansion
 * `[tail, head]` and evaluates the 5×5 lifting determinant entirely
 * in expansion arithmetic.
 */
function insphereExact(
    aex: number, aey: number, aez: number,
    bex: number, bey: number, bez: number,
    cex: number, cey: number, cez: number,
    dex: number, dey: number, dez: number,
    aexT: number, aeyT: number, aezT: number,
    bexT: number, beyT: number, bezT: number,
    cexT: number, ceyT: number, cezT: number,
    dexT: number, deyT: number, dezT: number,
): number {
    const ax = [aexT, aex], ay = [aeyT, aey], az = [aezT, aez];
    const bx = [bexT, bex], by = [beyT, bey], bz = [bezT, bez];
    const cx = [cexT, cex], cy = [ceyT, cey], cz = [cezT, cez];
    const dx = [dexT, dex], dy = [deyT, dey], dz = [dezT, dez];

    // 2×2 minors in xy.
    const abXY = expansionDiff(multiplyExpansions(ax, by), multiplyExpansions(bx, ay));
    const bcXY = expansionDiff(multiplyExpansions(bx, cy), multiplyExpansions(cx, by));
    const cdXY = expansionDiff(multiplyExpansions(cx, dy), multiplyExpansions(dx, cy));
    const daXY = expansionDiff(multiplyExpansions(dx, ay), multiplyExpansions(ax, dy));
    const acXY = expansionDiff(multiplyExpansions(ax, cy), multiplyExpansions(cx, ay));
    const bdXY = expansionDiff(multiplyExpansions(bx, dy), multiplyExpansions(dx, by));

    // 3×3 minors (xy-z).
    const abc = expansionSum(
        expansionSum(multiplyExpansions(az, bcXY), negateExpansion(multiplyExpansions(bz, acXY))),
        multiplyExpansions(cz, abXY),
    );
    const bcd = expansionSum(
        expansionSum(multiplyExpansions(bz, cdXY), negateExpansion(multiplyExpansions(cz, bdXY))),
        multiplyExpansions(dz, bcXY),
    );
    const cda = expansionSum(
        expansionSum(multiplyExpansions(cz, daXY), multiplyExpansions(dz, acXY)),
        multiplyExpansions(az, cdXY),
    );
    const dab = expansionSum(
        expansionSum(multiplyExpansions(dz, abXY), multiplyExpansions(az, bdXY)),
        multiplyExpansions(bz, daXY),
    );

    // Lifted squared lengths in exact arithmetic.
    const alift = expansionSum(
        expansionSum(multiplyExpansions(ax, ax), multiplyExpansions(ay, ay)),
        multiplyExpansions(az, az),
    );
    const blift = expansionSum(
        expansionSum(multiplyExpansions(bx, bx), multiplyExpansions(by, by)),
        multiplyExpansions(bz, bz),
    );
    const clift = expansionSum(
        expansionSum(multiplyExpansions(cx, cx), multiplyExpansions(cy, cy)),
        multiplyExpansions(cz, cz),
    );
    const dlift = expansionSum(
        expansionSum(multiplyExpansions(dx, dx), multiplyExpansions(dy, dy)),
        multiplyExpansions(dz, dz),
    );

    const adet = multiplyExpansions(alift, bcd);
    const bdet = multiplyExpansions(blift, cda);
    const cdet = multiplyExpansions(clift, dab);
    const ddet = multiplyExpansions(dlift, abc);

    // det = (dlift * abc - clift * dab) + (blift * cda - alift * bcd)
    const sumDC = expansionDiff(ddet, cdet);
    const sumBA = expansionDiff(bdet, adet);
    const finalExp = expansionSum(sumDC, sumBA);

    return estimate(finalExp);
}

