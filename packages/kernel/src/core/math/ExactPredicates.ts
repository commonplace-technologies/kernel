/**
 * ADR-036 Phase 1 — Exact geometric predicates.
 *
 * Adaptive-precision implementations of the orientation predicates
 * used by robust geometric algorithms:
 *
 *   - `orient2d(a, b, c)`   — signed area of triangle `abc`
 *   - `orient3d(a, b, c, d)` — signed volume of tetrahedron `abcd`
 *   - `planeSide(p, anchor, normal)` — side of a plane given by value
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
 * Shewchuk's analysis assumes no overflow or underflow. Every predicate
 * checks its coordinates against the range where that holds
 * ({@link ./ExactRange.ts}) and computes the sign with integers for
 * finite coordinates outside it (after trying a power-of-two scale that
 * brings them in), so the sign is exact for any finite input.
 *
 * Reference: Shewchuk 1997, §4 (orient2d) and §5 (orient3d). The C
 * reference implementation in `predicates.c` is the checked port
 * target; the TS here matches its structure operation-for-operation
 * for the static-error / adaptive split.
 *
 * @see {@link ./ExactArithmetic.ts}
 */

import type { Vector3 } from './linear';
import {
    estimate,
    expansionDiff,
    expansionSum,
    scaleExpansion,
    twoDiff,
    twoProduct,
    twoTwoDiff,
} from './ExactArithmetic';
import {
    allFinite,
    inExactRange,
    orient2dSignExact,
    orient3dSignExact,
    planeSideExact,
    rangeScale,
    timesPowerOfTwo,
} from './ExactRange';
import { UNIT_ROUNDOFF } from './tolerances/basis';
import {
    EXACT_PERMANENT_MAX,
    EXACT_PERMANENT_MIN,
    EXACT_PRODUCT_MAX,
    EXACT_PRODUCT_MIN,
    EXACT_Z_DIFFERENCE_MAX,
} from './tolerances/math';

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
export function planeSide(p: Xyz, anchor: Xyz, normal: Xyz): -1 | 0 | 1 {
    const xs = [p.x, p.y, p.z, anchor.x, anchor.y, anchor.z, normal.x, normal.y, normal.z];
    if (!xs.every(inExactRange) && allFinite(xs)) {
        // Homogeneous in (p, anchor) and in normal apart: one scale each.
        const k = rangeScale(xs.slice(0, 6));
        const j = rangeScale(xs.slice(6));
        if (k === null || j === null) return planeSideExact(p, anchor, normal);
        return planeSide(scaledPoint(p, k), scaledPoint(anchor, k), scaledPoint(normal, j));
    }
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

/** A point by its three coordinates: a `Vector3`, or any `{ x, y, z }`. */
type Xyz = { readonly x: number; readonly y: number; readonly z: number };

/** The sign of `x` as `-1`, `0` or `1` (never `-0`). */
const signOf = (x: number): -1 | 0 | 1 => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** `v` with each coordinate times `2^k` ({@link timesPowerOfTwo}). */
const scaledPoint = (v: Xyz, k: number): Xyz =>
    ({ x: timesPowerOfTwo(v.x, k), y: timesPowerOfTwo(v.y, k), z: timesPowerOfTwo(v.z, k) });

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
 * close to collinear, for any finite coordinates. This is the key
 * property the BSP-tree Booleans in Phase 2+ of ADR-036 depend on.
 * Outside the range of {@link ./ExactRange.ts} the result is only the
 * sign (`-1`, `0` or `1`), computed with integers.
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
    return orient2dFrom(ax, ay, bx, by, cx, cy, false);
}

/**
 * {@link orient2dXY}'s body. `inRange` says the caller has checked that
 * every coordinate is in the range of {@link ./ExactRange.ts}; until then
 * a product outside the normal range, or the adaptive stage, sends the
 * call to {@link orient2dOutOfRange} (the hot path pays two comparisons).
 */
function orient2dFrom(
    ax: number, ay: number, bx: number, by: number, cx: number, cy: number, inRange: boolean,
): number {
    const acx = ax - cx;
    const bcx = bx - cx;
    const acy = ay - cy;
    const bcy = by - cy;
    const detLeft = acx * bcy;
    const detRight = acy * bcx;
    // Shewchuk's bound holds while each product is finite and normal, or
    // an exact zero: an overflow, or an underflow below the normal range,
    // has no relative error bound.
    if (!inRange) {
        const l = Math.abs(detLeft);
        const r = Math.abs(detRight);
        if (
            !(l <= EXACT_PRODUCT_MAX && r <= EXACT_PRODUCT_MAX) ||
            (l < EXACT_PRODUCT_MIN && acx !== 0 && bcy !== 0) ||
            (r < EXACT_PRODUCT_MIN && acy !== 0 && bcx !== 0)
        ) {
            return orient2dOutOfRange(ax, ay, bx, by, cx, cy);
        }
    }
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

    // Fast path failed — full adaptive evaluation in expansion arithmetic,
    // which is exact only for coordinates in range.
    if (!inRange) return orient2dOutOfRange(ax, ay, bx, by, cx, cy);
    return orient2dAdapt(ax, ay, bx, by, cx, cy, detSum);
}

/**
 * {@link orient2dXY} where the floating-point path may not be exact: in
 * range, that path after all; finite, that path on the coordinates scaled
 * by a power of two into the range, or the sign by integers when they
 * span more than it; otherwise the floating-point answer (`NaN` or an
 * infinity).
 */
function orient2dOutOfRange(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
    const xs = [ax, ay, bx, by, cx, cy];
    if (xs.every(inExactRange) || !allFinite(xs)) return orient2dFrom(ax, ay, bx, by, cx, cy, true);
    const k = rangeScale(xs);
    if (k === null) return orient2dSignExact(ax, ay, bx, by, cx, cy);
    const s = (x: number) => timesPowerOfTwo(x, k);
    return signOf(orient2dFrom(s(ax), s(ay), s(bx), s(by), s(cx), s(cy), true));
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
    return orient3dFrom(a, b, c, d, false);
}

/** {@link orient3d}'s body; `inRange` as in {@link orient2dFrom}. */
function orient3dFrom(a: Xyz, b: Xyz, c: Xyz, d: Xyz, inRange: boolean): number {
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

    const adzAbs = Math.abs(adz);
    const bdzAbs = Math.abs(bdz);
    const cdzAbs = Math.abs(cdz);
    const permanent =
        (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * adzAbs +
        (Math.abs(cdxady) + Math.abs(adxcdy)) * bdzAbs +
        (Math.abs(adxbdy) + Math.abs(bdxady)) * cdzAbs;

    // The bound holds while nothing overflows and any product that falls
    // below the normal range sits inside the bound's second-order term
    // (EXACT_PERMANENT_MIN says why).
    if (
        !inRange &&
        !(permanent >= EXACT_PERMANENT_MIN && permanent <= EXACT_PERMANENT_MAX &&
          adzAbs <= EXACT_Z_DIFFERENCE_MAX && bdzAbs <= EXACT_Z_DIFFERENCE_MAX && cdzAbs <= EXACT_Z_DIFFERENCE_MAX)
    ) {
        return orient3dOutOfRange(a, b, c, d);
    }

    const errBound = ORIENT3D_ERROR_A * permanent;
    if (detShewchuk > errBound || -detShewchuk > errBound) return -detShewchuk;

    if (!inRange) return orient3dOutOfRange(a, b, c, d);
    return -orient3dAdapt(a, b, c, d, permanent);
}

/** {@link orient3d} where the floating-point path may not be exact; as {@link orient2dOutOfRange}. */
function orient3dOutOfRange(a: Xyz, b: Xyz, c: Xyz, d: Xyz): number {
    const xs = [a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z];
    if (xs.every(inExactRange) || !allFinite(xs)) return orient3dFrom(a, b, c, d, true);
    const k = rangeScale(xs);
    if (k === null) return orient3dSignExact(a, b, c, d);
    return signOf(orient3dFrom(scaledPoint(a, k), scaledPoint(b, k), scaledPoint(c, k), scaledPoint(d, k), true));
}

/**
 * Adaptive fallback for {@link orient3d}.
 *
 * Computes the determinant as a sum of three terms `adz · (bdx·cdy −
 * cdx·bdy)` + ... ; each parenthesized difference is a 4-component
 * expansion, scaled by `adz` / `bdz` / `cdz` and summed.
 */
function orient3dAdapt(
    a: Xyz,
    b: Xyz,
    c: Xyz,
    d: Xyz,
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
 * Multiply two expansions component-wise via repeated scaling.
 *
 * Used by the fully-exact `orient3d` fallback. Complexity `O(|e| · |f|)` — slow but rarely invoked.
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

