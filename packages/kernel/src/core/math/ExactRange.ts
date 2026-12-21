/**
 * The coordinate range in which the floating-point exact predicates are
 * exact, and the integer fallback for finite coordinates outside it.
 *
 * Shewchuk's adaptive-precision predicates (`ExactPredicates.ts`) and the
 * expansion arithmetic under them (`ExactArithmetic.ts`) assume that no
 * operation overflows or underflows. Two operations break that at the
 * ends of the double range:
 *
 *   - Veltkamp splitting multiplies by `2^27 + 1`, so it overflows to
 *     `Infinity` for magnitudes above about `2^996`, and Dekker's product
 *     returns `NaN` there.
 *   - Dekker's product is exact only while the rounding error of the
 *     product is representable: when the factors' exponents sum below
 *     about `-970`, the low part is lost, and a rounded product that
 *     falls into the subnormal range no longer has the relative error
 *     the static error bounds assume. Knuth's TwoSum stays exact there.
 *
 * Inside the range below, nothing overflows or underflows. Every nonzero
 * coordinate has `2^-212 ≤ |x| ≤ 2^212`, so a coordinate difference or its
 * rounding error is a nonzero multiple of `2^-264` or zero, and lies below
 * `2^213`. The deepest product any predicate forms is of degree three
 * (`orient3d`'s exact stage: tail × tail × tail, then its error bound
 * `ORIENT3D_ERROR_C ≈ 2^-100` times the permanent), whose least bit is at
 * least `2^-792` and its error bound at least `2^-892`: both normal. The
 * largest is below `2^639`, far from splitting's `2^996`. The polygon area
 * sign and `planeSide` form degree-two products of coordinates, inside
 * the same margins.
 *
 * Outside the range, a power of two that brings every coordinate into it
 * ({@link rangeScale}) keeps the floating-point path when one exists: the
 * determinants are homogeneous, so the sign does not change. Coordinates
 * that differ by more than the range get their sign from BigInt
 * integers: every
 * double is an integer multiple of `2^-1074`, so scaling by `2^1074`
 * turns sums and products of doubles into integer arithmetic, whose sign
 * is the truth. A model never reaches these magnitudes in ordinary use,
 * so the fallback costs nothing there; it exists so that a file the
 * kernel reads cannot make a predicate return `NaN` or a false zero.
 * @module
 */

import { EXACT_RANGE_MAX, EXACT_RANGE_MIN } from './tolerances/math';
import * as libm from './fdlibm';

export { EXACT_RANGE_MAX, EXACT_RANGE_MIN };

/**
 * Whether `x` is zero or inside the range where the floating-point
 * predicates are exact. `NaN` and the infinities are not.
 * @internal
 */
export function inExactRange(x: number): boolean {
    const a = Math.abs(x);
    return a === 0 || (a >= EXACT_RANGE_MIN && a <= EXACT_RANGE_MAX);
}

/**
 * Whether every coordinate is finite: the scaled and integer paths take
 * only these. A non-finite coordinate keeps the floating-point path and
 * its `NaN`. Such a coordinate never reaches a predicate from outside the
 * kernel: a verb refuses a number that is not finite
 * (`invalid-operands#infinite`), `loadMesh` refuses a document holding
 * one, each file reader refuses or leaves out a record holding one, and
 * validator rule 5 refuses such a position in a mesh.
 * @internal
 */
export function allFinite(xs: readonly number[]): boolean {
    for (const x of xs) if (!Number.isFinite(x)) return false;
    return true;
}

/** `⌊log₂ a⌋` for a finite `a > 0`, exactly (subnormals included). */
function exponentOf(a: number): number {
    let e = Math.floor(libm.log2(a));
    // `Math.log2` may round across a power of two; `2 ** e` is exact here.
    if (2 ** e > a) e--;
    else if (2 ** (e + 1) <= a) e++;
    return e;
}

/** The binary exponents of the range's ends: `[2^BOTTOM, 2^TOP)` holds every nonzero coordinate after {@link rangeScale}. */
const TOP = libm.log2(EXACT_RANGE_MAX);
const BOTTOM = libm.log2(EXACT_RANGE_MIN);

/**
 * The power of two `k` that brings every nonzero coordinate of `xs` into
 * the range where the floating-point predicates are exact, or `null` when
 * no single one does (the coordinates span more than the range: mixed
 * exponents). The largest lands just below the range's top.
 *
 * Every orientation determinant is homogeneous in the coordinates, so
 * scaling them all by `2^k` scales it by a positive power of two and keeps
 * its sign; and multiplying a finite double by a power of two is exact
 * while the result is normal, which it is inside the range
 * ({@link timesPowerOfTwo}). This is the power-of-two normalization:
 * uniformly huge or tiny input keeps the floating-point path, and only
 * input whose own coordinates differ by more than the range goes to the
 * integers. `xs` finite.
 * @internal
 */
export function rangeScale(xs: readonly number[]): number | null {
    let max = 0;
    let min = Infinity;
    for (const x of xs) {
        const a = Math.abs(x);
        if (a === 0) continue;
        if (a > max) max = a;
        if (a < min) min = a;
    }
    if (max === 0) return 0;
    const k = TOP - 1 - exponentOf(max);
    return exponentOf(min) + k >= BOTTOM ? k : null;
}

/**
 * `x · 2^k`, exact for a `k` from {@link rangeScale}: in two steps, since
 * `2^k` alone can overflow (`k` reaches about 1285 for subnormal input),
 * and each step's result lies between `x` and the final value, so neither
 * overflows nor drops a bit.
 * @internal
 */
export function timesPowerOfTwo(x: number, k: number): number {
    const half = Math.trunc(k / 2);
    return x * 2 ** half * 2 ** (k - half);
}

const view = new DataView(new ArrayBuffer(8));

/** `x · 2^1074` as a BigInt, exactly (`x` finite). */
function scaled(x: number): bigint {
    if (x === 0) return 0n;
    view.setFloat64(0, x);
    const bits = view.getBigUint64(0);
    const exponent = Number((bits >> 52n) & 0x7ffn);
    const fraction = bits & 0xfffffffffffffn;
    // Normal: (2^52 + fraction) · 2^(exponent − 1075); subnormal: fraction · 2^-1074.
    const magnitude = exponent === 0 ? fraction : (fraction | 0x10000000000000n) << BigInt(exponent - 1);
    return bits >> 63n ? -magnitude : magnitude;
}

const signOf = (v: bigint): -1 | 0 | 1 => (v > 0n ? 1 : v < 0n ? -1 : 0);

/**
 * The exact sign of `(a.x − c.x)(b.y − c.y) − (a.y − c.y)(b.x − c.x)`
 * for finite coordinates of any magnitude: `orient2d`'s sign.
 * @internal
 */
export function orient2dSignExact(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): -1 | 0 | 1 {
    const Cx = scaled(cx);
    const Cy = scaled(cy);
    const acx = scaled(ax) - Cx;
    const acy = scaled(ay) - Cy;
    const bcx = scaled(bx) - Cx;
    const bcy = scaled(by) - Cy;
    return signOf(acx * bcy - acy * bcx);
}

/**
 * The exact sign of `orient3d(a, b, c, d)` for finite coordinates of any
 * magnitude: minus the sign of the determinant whose rows are `a − d`,
 * `b − d`, `c − d`.
 * @internal
 */
export function orient3dSignExact(
    a: { readonly x: number; readonly y: number; readonly z: number },
    b: { readonly x: number; readonly y: number; readonly z: number },
    c: { readonly x: number; readonly y: number; readonly z: number },
    d: { readonly x: number; readonly y: number; readonly z: number },
): -1 | 0 | 1 {
    const dx = scaled(d.x);
    const dy = scaled(d.y);
    const dz = scaled(d.z);
    const adx = scaled(a.x) - dx, ady = scaled(a.y) - dy, adz = scaled(a.z) - dz;
    const bdx = scaled(b.x) - dx, bdy = scaled(b.y) - dy, bdz = scaled(b.z) - dz;
    const cdx = scaled(c.x) - dx, cdy = scaled(c.y) - dy, cdz = scaled(c.z) - dz;
    const det =
        adx * (bdy * cdz - bdz * cdy) -
        ady * (bdx * cdz - bdz * cdx) +
        adz * (bdx * cdy - bdy * cdx);
    return signOf(-det);
}

/**
 * The exact sign of `(p − anchor) · normal` for finite coordinates of any
 * magnitude: `planeSide`'s answer.
 * @internal
 */
export function planeSideExact(
    p: { readonly x: number; readonly y: number; readonly z: number },
    anchor: { readonly x: number; readonly y: number; readonly z: number },
    normal: { readonly x: number; readonly y: number; readonly z: number },
): -1 | 0 | 1 {
    return signOf(
        (scaled(p.x) - scaled(anchor.x)) * scaled(normal.x) +
        (scaled(p.y) - scaled(anchor.y)) * scaled(normal.y) +
        (scaled(p.z) - scaled(anchor.z)) * scaled(normal.z),
    );
}

/**
 * The exact sign of the shoelace sum `Σ (pᵢ.x · pᵢ₊₁.y − pᵢ.y · pᵢ₊₁.x)`
 * of a closed polyline, for finite coordinates of any magnitude.
 * @internal
 */
export function shoelaceSignExact(pts: readonly { readonly x: number; readonly y: number }[]): -1 | 0 | 1 {
    const n = pts.length;
    let sum = 0n;
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % n];
        sum += scaled(p.x) * scaled(q.y) - scaled(p.y) * scaled(q.x);
    }
    return signOf(sum);
}
