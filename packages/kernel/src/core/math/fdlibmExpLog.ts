/**
 * The exponential and logarithm functions of the kernel's own libm, and
 * the hyperbolic functions built on them: fdlibm 5.3 in plain arithmetic.
 * See `fdlibm.ts` for why, and for Sun's notice, which covers this file:
 *
 *   Copyright (C) 1993-2004 by Sun Microsystems, Inc. All rights reserved.
 *
 *   Developed at SunSoft, a Sun Microsystems, Inc. business.
 *   Permission to use, copy, modify, and distribute this
 *   software is freely granted, provided that this notice
 *   is preserved.
 * @module
 */
import { fromWords, hiWord, loWord, withHiWord } from './fdlibmBits';

// ---------------------------------------------------------------------------
// exp, expm1

const O_THRESHOLD = 7.09782712893383973096e+02;
const U_THRESHOLD = -7.45133219101941108420e+02;
const LN2_HI = 6.93147180369123816490e-01;
const LN2_LO = 1.90821492927058770002e-10;
const INVLN2 = 1.44269504088896338700e+00;
const TWOM1000 = 9.33263618503218878990e-302;
const EP1 = 1.66666666666666019037e-01;
const EP2 = -2.77777777770155933842e-03;
const EP3 = 6.61375632143793436117e-05;
const EP4 = -1.65339022054652515390e-06;
const EP5 = 4.13813679705723846039e-08;

/**
 * eˣ, the same to the bit in every engine.
 * @internal
 */
export function exp(x: number): number {
    const hxs = hiWord(x);
    const xsb = (hxs >>> 31) & 1;
    const hx = hxs & 0x7fffffff;
    let hi = 0, lo = 0, k = 0;
    if (hx >= 0x40862E42) { // |x| ≥ 709.78
        if (hx >= 0x7ff00000) {
            if (((hx & 0xfffff) | loWord(x)) !== 0) return x + x; // NaN
            return xsb === 0 ? x : 0.0;
        }
        if (x > O_THRESHOLD) return Infinity;
        if (x < U_THRESHOLD) return 0;
    }
    if (hx > 0x3fd62e42) { // |x| > 0.5·ln 2
        if (hx < 0x3FF0A2B2) { // |x| < 1.5·ln 2
            hi = x - (xsb === 0 ? LN2_HI : -LN2_HI);
            lo = xsb === 0 ? LN2_LO : -LN2_LO;
            k = 1 - xsb - xsb;
        } else {
            k = (INVLN2 * x + (xsb === 0 ? 0.5 : -0.5)) | 0;
            const t = k;
            hi = x - t * LN2_HI;
            lo = t * LN2_LO;
        }
        x = hi - lo;
    } else if (hx < 0x3e300000) { // |x| < 2^-28
        return 1.0 + x;
    } else {
        k = 0;
    }
    const t = x * x;
    const c = x - t * (EP1 + t * (EP2 + t * (EP3 + t * (EP4 + t * EP5))));
    if (k === 0) return 1.0 - ((x * c) / (c - 2.0) - x);
    const y = 1.0 - ((lo - (x * c) / (2.0 - c)) - hi);
    if (k >= -1021) return withHiWord(y, hiWord(y) + (k << 20));
    return withHiWord(y, hiWord(y) + ((k + 1000) << 20)) * TWOM1000;
}

const Q1 = -3.33333333333331316428e-02;
const Q2 = 1.58730158725481460165e-03;
const Q3 = -7.93650757867487942473e-05;
const Q4 = 4.00821782732936239552e-06;
const Q5 = -2.01099218183624371326e-07;

/**
 * eˣ − 1, the same to the bit in every engine.
 * @internal
 */
export function expm1(x: number): number {
    const hxs = hiWord(x);
    const xsb = hxs & 0x80000000;
    const hx = hxs & 0x7fffffff;
    let hi: number, lo: number, k: number, c = 0;
    if (hx >= 0x4043687A) { // |x| ≥ 56·ln 2
        if (hx >= 0x40862E42) { // |x| ≥ 709.78
            if (hx >= 0x7ff00000) {
                if (((hx & 0xfffff) | loWord(x)) !== 0) return x + x;
                return xsb === 0 ? x : -1.0;
            }
            if (x > O_THRESHOLD) return Infinity;
        }
        if (xsb !== 0) return -1.0; // x < -56·ln 2
    }
    if (hx > 0x3fd62e42) { // |x| > 0.5·ln 2
        if (hx < 0x3FF0A2B2) { // |x| < 1.5·ln 2
            if (xsb === 0) { hi = x - LN2_HI; lo = LN2_LO; k = 1; }
            else { hi = x + LN2_HI; lo = -LN2_LO; k = -1; }
        } else {
            k = (INVLN2 * x + (xsb === 0 ? 0.5 : -0.5)) | 0;
            const t = k;
            hi = x - t * LN2_HI;
            lo = t * LN2_LO;
        }
        x = hi - lo;
        c = (hi - x) - lo;
    } else if (hx < 0x3c900000) { // |x| < 2^-54
        return x;
    } else {
        k = 0;
    }
    const hfx = 0.5 * x;
    const hxsq = x * hfx;
    const r1 = 1.0 + hxsq * (Q1 + hxsq * (Q2 + hxsq * (Q3 + hxsq * (Q4 + hxsq * Q5))));
    let t = 3.0 - r1 * hfx;
    let e = hxsq * ((r1 - t) / (6.0 - x * t));
    if (k === 0) return x - (x * e - hxsq);
    e = x * (e - c) - c;
    e -= hxsq;
    if (k === -1) return 0.5 * (x - e) - 0.5;
    if (k === 1) {
        if (x < -0.25) return -2.0 * (e - (x + 0.5));
        return 1.0 + 2.0 * (x - e);
    }
    let y: number;
    if (k <= -2 || k > 56) {
        y = 1.0 - (e - x);
        y = withHiWord(y, hiWord(y) + (k << 20));
        return y - 1.0;
    }
    if (k < 20) {
        t = fromWords(0x3ff00000 - (0x200000 >> k), 0); // 1 − 2^-k
        y = t - (e - x);
        return withHiWord(y, hiWord(y) + (k << 20));
    }
    t = fromWords((0x3ff - k) << 20, 0); // 2^-k
    y = x - (e + t);
    y += 1.0;
    return withHiWord(y, hiWord(y) + (k << 20));
}

// ---------------------------------------------------------------------------
// log, log1p, log2, log10

const TWO54 = 1.80143985094819840000e+16;
const LG1 = 6.666666666666735130e-01;
const LG2 = 3.999999999940941908e-01;
const LG3 = 2.857142874366239149e-01;
const LG4 = 2.222219843214978396e-01;
const LG5 = 1.818357216161805012e-01;
const LG6 = 1.531383769920937332e-01;
const LG7 = 1.479819860511658591e-01;

/**
 * ln x, the same to the bit in every engine.
 * @internal
 */
export function log(x: number): number {
    let hx = hiWord(x);
    const lx = loWord(x);
    let k = 0;
    if (hx < 0x00100000) { // x < 2^-1022
        if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
        if (hx < 0) return NaN;
        k -= 54;
        x *= TWO54;
        hx = hiWord(x);
    }
    if (hx >= 0x7ff00000) return x + x;
    k += (hx >> 20) - 1023;
    hx &= 0x000fffff;
    let i = (hx + 0x95f64) & 0x100000;
    x = withHiWord(x, hx | (i ^ 0x3ff00000)); // normalize x or x/2
    k += i >> 20;
    const f = x - 1.0;
    if ((0x000fffff & (2 + hx)) < 3) { // |f| < 2^-20
        if (f === 0) return k === 0 ? 0 : k * LN2_HI + k * LN2_LO;
        const R = f * f * (0.5 - 0.3333333333333333 * f);
        if (k === 0) return f - R;
        return k * LN2_HI - ((R - k * LN2_LO) - f);
    }
    const s = f / (2.0 + f);
    const dk = k;
    const z = s * s;
    i = hx - 0x6147a;
    const w = z * z;
    const j = 0x6b851 - hx;
    const t1 = w * (LG2 + w * (LG4 + w * LG6));
    const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    i |= j;
    const R = t2 + t1;
    if (i > 0) {
        const hfsq = 0.5 * f * f;
        if (k === 0) return f - (hfsq - s * (hfsq + R));
        return dk * LN2_HI - ((hfsq - (s * (hfsq + R) + dk * LN2_LO)) - f);
    }
    if (k === 0) return f - s * (f - R);
    return dk * LN2_HI - ((s * (f - R) - dk * LN2_LO) - f);
}

/**
 * ln(1 + x), the same to the bit in every engine.
 * @internal
 */
export function log1p(x: number): number {
    const hx = hiWord(x);
    const ax = hx & 0x7fffffff;
    let k = 1, f = 0, c = 0, hu = 0;
    if (hx < 0x3FDA827A) { // x < 0.41422
        if (ax >= 0x3ff00000) return x === -1.0 ? -Infinity : NaN; // x ≤ -1
        if (ax < 0x3e200000) { // |x| < 2^-29
            if (ax < 0x3c900000) return x; // |x| < 2^-54
            return x - x * x * 0.5;
        }
        if (hx > 0 || hx <= (0xbfd2bec3 | 0)) { k = 0; f = x; hu = 1; } // -0.2929 < x < 0.41422
    }
    if (hx >= 0x7ff00000) return x + x;
    if (k !== 0) {
        let u: number;
        if (hx < 0x43400000) {
            u = 1.0 + x;
            hu = hiWord(u);
            k = (hu >> 20) - 1023;
            c = k > 0 ? 1.0 - (u - x) : x - (u - 1.0);
            c /= u;
        } else {
            u = x;
            hu = hiWord(u);
            k = (hu >> 20) - 1023;
            c = 0;
        }
        hu &= 0x000fffff;
        if (hu < 0x6a09e) {
            u = withHiWord(u, hu | 0x3ff00000);
        } else {
            k += 1;
            u = withHiWord(u, hu | 0x3fe00000);
            hu = (0x00100000 - hu) >> 2;
        }
        f = u - 1.0;
    }
    const hfsq = 0.5 * f * f;
    if (hu === 0) { // |f| < 2^-20
        if (f === 0) {
            if (k === 0) return 0;
            c += k * LN2_LO;
            return k * LN2_HI + c;
        }
        const R = hfsq * (1.0 - 0.6666666666666666 * f);
        if (k === 0) return f - R;
        return k * LN2_HI - ((R - (k * LN2_LO + c)) - f);
    }
    const s = f / (2.0 + f);
    const z = s * s;
    const R = z * (LG1 + z * (LG2 + z * (LG3 + z * (LG4 + z * (LG5 + z * (LG6 + z * LG7))))));
    if (k === 0) return f - (hfsq - s * (hfsq + R));
    return k * LN2_HI - ((hfsq - (s * (hfsq + R) + (k * LN2_LO + c))) - f);
}

const IVLN10 = 4.34294481903251816668e-01;
const LOG10_2HI = 3.01029995663611771306e-01;
const LOG10_2LO = 3.69423907715893078616e-13;

/**
 * log₁₀ x, the same to the bit in every engine.
 * @internal
 */
export function log10(x: number): number {
    let hx = hiWord(x);
    const lx = loWord(x);
    let k = 0;
    if (hx < 0x00100000) {
        if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
        if (hx < 0) return NaN;
        k -= 54;
        x *= TWO54;
        hx = hiWord(x);
    }
    if (hx >= 0x7ff00000) return x + x;
    k += (hx >> 20) - 1023;
    const i = (k >>> 31) & 1;
    hx = (hx & 0x000fffff) | ((0x3ff - i) << 20);
    const y = k + i;
    x = withHiWord(x, hx);
    const z = y * LOG10_2LO + IVLN10 * log(x);
    return z + y * LOG10_2HI;
}

const IVLN2HI = 1.44269504072144627571e+00;
const IVLN2LO = 1.67517131648865118353e-10;

/**
 * log₂ x, the same to the bit in every engine; exact at every power of two.
 * @internal
 */
export function log2(x: number): number {
    let hx = hiWord(x);
    const lx = loWord(x);
    let k = 0;
    if (hx < 0x00100000) {
        if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
        if (hx < 0) return NaN;
        k -= 54;
        x *= TWO54;
        hx = hiWord(x);
    }
    if (hx >= 0x7ff00000) return x + x;
    k += (hx >> 20) - 1023;
    hx &= 0x000fffff;
    // Normalize the significand to [√2/2, √2), as log does.
    const i = (hx + 0x95f64) & 0x100000;
    x = withHiWord(x, hx | (i ^ 0x3ff00000));
    k += i >> 20;
    if (x === 1.0) return k;
    const l = log(x);
    return k + (l * IVLN2LO + l * IVLN2HI);
}

// ---------------------------------------------------------------------------
// sinh, cosh, asinh

/**
 * sinh x, the same to the bit in every engine.
 * @internal
 */
export function sinh(x: number): number {
    const jx = hiWord(x);
    const ix = jx & 0x7fffffff;
    if (ix >= 0x7ff00000) return x + x;
    const h = jx < 0 ? -0.5 : 0.5;
    if (ix < 0x40360000) { // |x| < 22
        if (ix < 0x3e300000) return x; // |x| < 2^-28
        const t = expm1(Math.abs(x));
        if (ix < 0x3ff00000) return h * (2.0 * t - t * t / (t + 1.0));
        return h * (t + t / (t + 1.0));
    }
    if (ix < 0x40862E42) return h * exp(Math.abs(x)); // |x| < ln(MAXDOUBLE)
    const lx = loWord(x);
    if (ix < 0x408633CE || (ix === 0x408633ce && lx <= 0x8fb9f87d)) { // |x| < overflow threshold
        const w = exp(0.5 * Math.abs(x));
        const t = h * w;
        return t * w;
    }
    return x * Infinity;
}

/**
 * cosh x, the same to the bit in every engine.
 * @internal
 */
export function cosh(x: number): number {
    const ix = hiWord(x) & 0x7fffffff;
    if (ix >= 0x7ff00000) return x * x;
    if (ix < 0x3fd62e43) { // |x| < 0.5·ln 2
        const t = expm1(Math.abs(x));
        const w = 1.0 + t;
        if (ix < 0x3c800000) return w; // cosh(tiny) = 1
        return 1.0 + (t * t) / (w + w);
    }
    if (ix < 0x40360000) { // |x| < 22
        const t = exp(Math.abs(x));
        return 0.5 * t + 0.5 / t;
    }
    if (ix < 0x40862E42) return 0.5 * exp(Math.abs(x));
    const lx = loWord(x);
    if (ix < 0x408633CE || (ix === 0x408633ce && lx <= 0x8fb9f87d)) {
        const w = exp(0.5 * Math.abs(x));
        const t = 0.5 * w;
        return t * w;
    }
    return Infinity;
}

const LN2 = 6.93147180559945286227e-01;

/**
 * asinh x, the same to the bit in every engine.
 * @internal
 */
export function asinh(x: number): number {
    const hx = hiWord(x);
    const ix = hx & 0x7fffffff;
    if (ix >= 0x7ff00000) return x + x;
    if (ix < 0x3e300000) return x; // |x| < 2^-28
    let w: number;
    if (ix > 0x41b00000) { // |x| > 2^28
        w = log(Math.abs(x)) + LN2;
    } else if (ix > 0x40000000) { // 2 < |x| ≤ 2^28
        const t = Math.abs(x);
        w = log(2.0 * t + 1.0 / (Math.sqrt(x * x + 1.0) + t));
    } else { // 2^-28 ≤ |x| ≤ 2
        const t = x * x;
        w = log1p(Math.abs(x) + t / (1.0 + Math.sqrt(1.0 + t)));
    }
    return hx > 0 ? w : -w;
}
