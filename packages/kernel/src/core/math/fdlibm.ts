/**
 * The kernel's own sine, cosine, arctangent and the other transcendental
 * functions, written in plain arithmetic so that every JavaScript engine
 * computes the same bits.
 *
 * ECMAScript leaves `Math.sin`, `Math.cos`, `Math.atan2` and the rest
 * "implementation-approximated": each engine picks its own algorithm, and
 * the results differ in the last bit or two. Measured 2026-12-21 on 184,616
 * arguments sampled from the kernel's integration and Boolean tests:
 * JavaScriptCore (Safari) and V8 (Chrome) disagreed on 4.8% of them, and
 * V8 in Node 22 and Node 24 disagreed with each other on 920. Those last bits reach decisions: with every result moved by one
 * unit in the last place, between one and four of 1,799 tests gave another
 * answer, all of them Booleans where two solids only just touch. The same
 * edit could be answered in one browser and refused in another
 * (docs/PORTABILITY.md, "The transcendental functions").
 *
 * These are ports of fdlibm, the Sun library V8's own versions come from.
 * Every step is an IEEE 754 operation (`+ - * /`, `Math.sqrt`, integer bit
 * work on the halves of a double), each of which the language fixes to the
 * bit, so the results are the same in every engine and in a port to another
 * language. They are faithfully rounded (under one unit in the last place),
 * not correctly rounded. `fdlibm.test.ts` checks them against V8 where V8
 * runs fdlibm, against fixed results where it does not, and against
 * 200-bit references for the error bound.
 *
 * A lint rule (eslint.config.js) refuses the engine's versions in the
 * kernel and the packages beside it.
 *
 * Ported from fdlibm 5.3:
 *
 *   Copyright (C) 1993-2004 by Sun Microsystems, Inc. All rights reserved.
 *
 *   Developed at SunSoft, a Sun Microsystems, Inc. business.
 *   Permission to use, copy, modify, and distribute this
 *   software is freely granted, provided that this notice
 *   is preserved.
 *
 * The sine and cosine kernels follow the later FreeBSD revisions of the
 * same files (Bruce D. Evans), as does the cube root.
 * @module
 */

import { F64, U32, fromWords, withLoWord } from './fdlibmBits';

// The word readers of `fdlibmBits.ts`, here because every call below makes
// one: read through another module, they cost as much as the arithmetic
// wherever the modules are not bundled into one.
const WORD = new Float64Array(1);
const WORDS = new Uint32Array(WORD.buffer);
function hiWord(x: number): number { WORD[0] = x; return WORDS[1] | 0; }
function loWord(x: number): number { WORD[0] = x; return WORDS[0]; }

export { asinh, cosh, exp, expm1, log, log10, log1p, log2, sinh } from './fdlibmExpLog';

// ---------------------------------------------------------------------------
// Argument reduction: x = n·π/2 + (y0 + y1), |y0 + y1| ≤ π/4.

const INVPIO2 = 6.36619772367581382433e-01;
const PIO2_1 = 1.57079632673412561417e+00;
const PIO2_1T = 6.07710050650619224932e-11;
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_2T = 2.02226624879595063154e-21;
const PIO2_3 = 2.02226624871116645580e-21;
const PIO2_3T = 8.47842766036889956997e-32;
const TWO24 = 1.67772160000000000000e+07;
const TWON24 = 5.96046447753906250000e-08;

const NPIO2_HW = [
    0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C,
    0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C,
    0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A,
    0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C,
    0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB,
    0x404858EB, 0x404921FB,
];

/** 2/π in 24-bit pieces, for the reduction of large arguments. */
const TWO_OVER_PI = [
    0xA2F983, 0x6E4E44, 0x1529FC, 0x2757D1, 0xF534DD, 0xC0DB62,
    0x95993C, 0x439041, 0xFE5163, 0xABDEBB, 0xC561B7, 0x246E3A,
    0x424DD2, 0xE00649, 0x2EEA09, 0xD1921C, 0xFE1DEB, 0x1CB129,
    0xA73EE8, 0x8235F5, 0x2EBB44, 0x84E99C, 0x7026B4, 0x5F7E41,
    0x3991D6, 0x398353, 0x39F49C, 0x845F8B, 0xBDF928, 0x3B1FF8,
    0x97FFDE, 0x05980F, 0xEF2F11, 0x8B5A0A, 0x6D1F6D, 0x367ECF,
    0x27CB09, 0xB74F46, 0x3F669E, 0x5FEA2D, 0x7527BA, 0xC7EBE5,
    0xF17B3D, 0x0739F7, 0x8A5292, 0xEA6BFB, 0x5FB11F, 0x8D5D08,
    0x560330, 0x46FC7B, 0x6BABF0, 0xCFBC20, 0x9AF436, 0x1DA9E3,
    0x91615E, 0xE61B08, 0x659985, 0x5F14A0, 0x68408D, 0xFFD880,
    0x4D7327, 0x310606, 0x1556CA, 0x73A8C9, 0x60E27B, 0xC08C6B,
];

/** π/2 in pieces of 24 bits, for the reduction of large arguments. */
const PIO2_PIECES = [
    1.57079625129699707031e+00, 7.54978941586159635335e-08,
    5.39030252995776476554e-15, 3.28200341580791294123e-22,
    1.27065575308067607349e-29, 1.22933308981111328932e-36,
    2.73370053816464559624e-44, 2.16741683877804819444e-51,
];

/** x · 2^n, exactly, for the n the reduction uses (|n| well inside the exponent range). */
function scale2(x: number, n: number): number {
    while (n > 1023) { x *= 8.98846567431158e307; n -= 1023; } // 2^1023
    while (n < -1022) { x *= 2.2250738585072014e-308; n += 1022; } // 2^-1022
    return x * fromWords((n + 1023) << 20, 0);
}

const KR_F = new Float64Array(20);
const KR_Q = new Float64Array(20);
const KR_FQ = new Float64Array(20);
const KR_IQ = new Int32Array(20);

/**
 * fdlibm's __kernel_rem_pio2 for two-double precision (prec 2, jk 4): the
 * remainder of x (given as nx 24-bit pieces scaled by 2^e0) modulo π/2.
 */
function kernelRemPio2(x: Float64Array, y: Float64Array, e0: number, nx: number): number {
    const jk = 4;
    const jp = jk;
    const jx = nx - 1;
    let jv = ((e0 - 3) / 24) | 0;
    if (jv < 0) jv = 0;
    let q0 = e0 - 24 * (jv + 1);
    let j = jv - jx;
    const m = jx + jk;
    for (let i = 0; i <= m; i++, j++) KR_F[i] = j < 0 ? 0 : TWO_OVER_PI[j];
    for (let i = 0; i <= jk; i++) {
        let fw = 0;
        for (let k = 0; k <= jx; k++) fw += x[k] * KR_F[jx + i - k];
        KR_Q[i] = fw;
    }
    let jz = jk;
    for (;;) {
        // Distill q[] into iq[] reversingly.
        let z = KR_Q[jz];
        for (let i = 0, k = jz; k > 0; i++, k--) {
            const fw = (TWON24 * z) | 0;
            KR_IQ[i] = (z - TWO24 * fw) | 0;
            z = KR_Q[k - 1] + fw;
        }
        z = scale2(z, q0);
        z -= 8.0 * Math.floor(z * 0.125);
        let n = z | 0;
        z -= n;
        let ih = 0;
        if (q0 > 0) {
            const i = KR_IQ[jz - 1] >> (24 - q0);
            n += i;
            KR_IQ[jz - 1] -= i << (24 - q0);
            ih = KR_IQ[jz - 1] >> (23 - q0);
        } else if (q0 === 0) {
            ih = KR_IQ[jz - 1] >> 23;
        } else if (z >= 0.5) {
            ih = 2;
        }
        if (ih > 0) {
            n += 1;
            let carry = 0;
            for (let i = 0; i < jz; i++) {
                const v = KR_IQ[i];
                if (carry === 0) {
                    if (v !== 0) { carry = 1; KR_IQ[i] = 0x1000000 - v; }
                } else {
                    KR_IQ[i] = 0xffffff - v;
                }
            }
            if (q0 === 1) KR_IQ[jz - 1] &= 0x7fffff;
            else if (q0 === 2) KR_IQ[jz - 1] &= 0x3fffff;
            if (ih === 2) {
                z = 1.0 - z;
                if (carry !== 0) z -= scale2(1.0, q0);
            }
        }
        if (z === 0) {
            let v = 0;
            for (let i = jz - 1; i >= jk; i--) v |= KR_IQ[i];
            if (v === 0) {
                // Need recomputation with more terms.
                let k = 1;
                while (KR_IQ[jk - k] === 0) k++;
                for (let i = jz + 1; i <= jz + k; i++) {
                    KR_F[jx + i] = TWO_OVER_PI[jv + i];
                    let fw = 0;
                    for (let t = 0; t <= jx; t++) fw += x[t] * KR_F[jx + i - t];
                    KR_Q[i] = fw;
                }
                jz += k;
                continue;
            }
            jz -= 1;
            q0 -= 24;
            while (KR_IQ[jz] === 0) { jz -= 1; q0 -= 24; }
        } else {
            z = scale2(z, -q0);
            if (z >= TWO24) {
                const fw = (TWON24 * z) | 0;
                KR_IQ[jz] = (z - TWO24 * fw) | 0;
                jz += 1;
                q0 += 24;
                KR_IQ[jz] = fw;
            } else {
                KR_IQ[jz] = z | 0;
            }
        }
        let fw = scale2(1.0, q0);
        for (let i = jz; i >= 0; i--) { KR_Q[i] = fw * KR_IQ[i]; fw *= TWON24; }
        for (let i = jz; i >= 0; i--) {
            let s = 0;
            for (let k = 0; k <= jp && k <= jz - i; k++) s += PIO2_PIECES[k] * KR_Q[i + k];
            KR_FQ[jz - i] = s;
        }
        fw = 0;
        for (let i = jz; i >= 0; i--) fw += KR_FQ[i];
        y[0] = ih === 0 ? fw : -fw;
        fw = KR_FQ[0] - fw;
        for (let i = 1; i <= jz; i++) fw += KR_FQ[i];
        y[1] = ih === 0 ? fw : -fw;
        return n & 7;
    }
}

const RED = new Float64Array(2);
const TX = new Float64Array(3);

/** fdlibm's __ieee754_rem_pio2: n, with the remainder in RED[0] + RED[1]. */
function remPio2(x: number): number {
    const hx = hiWord(x);
    const ix = hx & 0x7fffffff;
    if (ix <= 0x3fe921fb) { RED[0] = x; RED[1] = 0; return 0; }
    if (ix < 0x4002d97c) { // |x| < 3π/4: n = ±1
        if (hx > 0) {
            let z = x - PIO2_1;
            if (ix !== 0x3ff921fb) {
                RED[0] = z - PIO2_1T;
                RED[1] = (z - RED[0]) - PIO2_1T;
            } else {
                z -= PIO2_2;
                RED[0] = z - PIO2_2T;
                RED[1] = (z - RED[0]) - PIO2_2T;
            }
            return 1;
        }
        let z = x + PIO2_1;
        if (ix !== 0x3ff921fb) {
            RED[0] = z + PIO2_1T;
            RED[1] = (z - RED[0]) + PIO2_1T;
        } else {
            z += PIO2_2;
            RED[0] = z + PIO2_2T;
            RED[1] = (z - RED[0]) + PIO2_2T;
        }
        return -1;
    }
    if (ix <= 0x413921fb) { // |x| ≤ 2^19·π/2
        const t = Math.abs(x);
        const n = (t * INVPIO2 + 0.5) | 0;
        const fn = n;
        let r = t - fn * PIO2_1;
        let w = fn * PIO2_1T;
        if (n < 32 && ix !== NPIO2_HW[n - 1]) {
            RED[0] = r - w;
        } else {
            const j = ix >> 20;
            RED[0] = r - w;
            let i = j - ((hiWord(RED[0]) >> 20) & 0x7ff);
            if (i > 16) {
                let u = r;
                w = fn * PIO2_2;
                r = u - w;
                w = fn * PIO2_2T - ((u - r) - w);
                RED[0] = r - w;
                i = j - ((hiWord(RED[0]) >> 20) & 0x7ff);
                if (i > 49) {
                    u = r;
                    w = fn * PIO2_3;
                    r = u - w;
                    w = fn * PIO2_3T - ((u - r) - w);
                    RED[0] = r - w;
                }
            }
        }
        RED[1] = (r - RED[0]) - w;
        if (hx < 0) { RED[0] = -RED[0]; RED[1] = -RED[1]; return -n; }
        return n;
    }
    if (ix >= 0x7ff00000) { RED[0] = RED[1] = x - x; return 0; }
    // Large arguments: z = |x| scaled to [2^23, 2^24).
    const e0 = (ix >> 20) - 1046;
    let z = fromWords(ix - (e0 << 20), loWord(x));
    for (let i = 0; i < 2; i++) {
        TX[i] = z | 0;
        z = (z - TX[i]) * TWO24;
    }
    TX[2] = z;
    let nx = 3;
    while (TX[nx - 1] === 0) nx--;
    const n = kernelRemPio2(TX, RED, e0, nx);
    if (hx < 0) { RED[0] = -RED[0]; RED[1] = -RED[1]; return -n; }
    return n;
}

// ---------------------------------------------------------------------------
// Kernels on [-π/4, π/4].

const S1 = -1.66666666666666324348e-01;
const S2 = 8.33333333332248946124e-03;
const S3 = -1.98412698298579493134e-04;
const S4 = 2.75573137070700676789e-06;
const S5 = -2.50507602534068634195e-08;
const S6 = 1.58969099521155010221e-10;

/** sin(x + y) for |x + y| ≤ π/4; iy = 0 when y is zero (FreeBSD k_sin.c). */
function kernelSin(x: number, y: number, iy: number): number {
    const z = x * x;
    const w = z * z;
    const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
    const v = z * x;
    if (iy === 0) return x + v * (S1 + z * r);
    return x - ((z * (0.5 * y - v * r) - y) - v * S1);
}

const C1 = 4.16666666666666019037e-02;
const C2 = -1.38888888888741095749e-03;
const C3 = 2.48015872894767294178e-05;
const C4 = -2.75573143513906633035e-07;
const C5 = 2.08757232129817482790e-09;
const C6 = -1.13596475577881948265e-11;

/** cos(x + y) for |x + y| ≤ π/4 (FreeBSD k_cos.c). */
function kernelCos(x: number, y: number): number {
    const z = x * x;
    let w = z * z;
    const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
    const hz = 0.5 * z;
    w = 1.0 - hz;
    return w + (((1.0 - w) - hz) + (z * r - x * y));
}

const T = [
    3.33333333333334091986e-01, 1.33333333333201242699e-01,
    5.39682539762260521377e-02, 2.18694882948595424599e-02,
    8.86323982359930005737e-03, 3.59207910759131235356e-03,
    1.45620945432529025516e-03, 5.88041240820264096874e-04,
    2.46463134818469906812e-04, 7.81794442939557092300e-05,
    7.14072491382608190305e-05, -1.85586374855275456654e-05,
    2.59073051863633712884e-05,
];
const PIO4 = 7.85398163397448278999e-01;
const PIO4LO = 3.06161699786838301793e-17;

/** tan(x + y) (iy = 1) or −1/tan(x + y) (iy = −1) for |x + y| ≤ π/4 (k_tan.c). */
function kernelTan(x: number, y: number, iy: number): number {
    const hx = hiWord(x);
    const ix = hx & 0x7fffffff;
    let z: number, r: number, v: number, w: number, s: number;
    if (ix < 0x3e300000) { // |x| < 2^-28
        if (((ix | loWord(x)) | (iy + 1)) === 0) return 1 / Math.abs(x);
        if (iy === 1) return x;
        w = x + y;
        z = withLoWord(w, 0);
        v = y - (z - x);
        const a = -1 / w;
        const t = withLoWord(a, 0);
        s = 1 + t * z;
        return t + a * (s + t * v);
    }
    if (ix >= 0x3FE59428) { // |x| ≥ 0.6744
        if (hx < 0) { x = -x; y = -y; }
        z = PIO4 - x;
        w = PIO4LO - y;
        x = z + w;
        y = 0.0;
    }
    z = x * x;
    w = z * z;
    r = T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * (T[9] + w * T[11]))));
    v = z * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * (T[10] + w * T[12])))));
    s = z * x;
    r = y + z * (s * (r + v) + y);
    r += T[0] * s;
    w = x + r;
    if (ix >= 0x3FE59428) {
        v = iy;
        return (1 - ((hx >> 30) & 2)) * (v - 2.0 * (x - (w * w / (w + v) - r)));
    }
    if (iy === 1) return w;
    z = withLoWord(w, 0);
    v = r - (z - x);
    const a = -1.0 / w;
    const t = withLoWord(a, 0);
    s = 1.0 + t * z;
    return t + a * (s + t * v);
}

// ---------------------------------------------------------------------------
// sin, cos, tan

/**
 * sin x, the same to the bit in every engine.
 * @internal
 */
export function sin(x: number): number {
    const ix = hiWord(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) {
        if (ix < 0x3e500000) return x; // |x| < 2^-26
        return kernelSin(x, 0, 0);
    }
    if (ix >= 0x7ff00000) return NaN;
    const n = remPio2(x);
    switch (n & 3) {
        case 0: return kernelSin(RED[0], RED[1], 1);
        case 1: return kernelCos(RED[0], RED[1]);
        case 2: return -kernelSin(RED[0], RED[1], 1);
        default: return -kernelCos(RED[0], RED[1]);
    }
}

/**
 * cos x, the same to the bit in every engine.
 * @internal
 */
export function cos(x: number): number {
    const ix = hiWord(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) {
        if (ix < 0x3e46a09e) return 1.0; // |x| < 2^-27·√2
        return kernelCos(x, 0);
    }
    if (ix >= 0x7ff00000) return NaN;
    const n = remPio2(x);
    switch (n & 3) {
        case 0: return kernelCos(RED[0], RED[1]);
        case 1: return -kernelSin(RED[0], RED[1], 1);
        case 2: return -kernelCos(RED[0], RED[1]);
        default: return kernelSin(RED[0], RED[1], 1);
    }
}

/**
 * sin x and cos x from one argument reduction, each to the bit what
 * {@link sin} and {@link cos} give. A point on a circle reads both, and
 * the reduction is most of the cost of each past π/4. The answer is
 * `[sin x, cos x]` in an array the next call overwrites: read it at once.
 * @internal
 */
export function sinCos(x: number): Float64Array {
    const ix = hiWord(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) {
        SIN_COS[0] = ix < 0x3e500000 ? x : kernelSin(x, 0, 0); // |x| < 2^-26
        SIN_COS[1] = ix < 0x3e46a09e ? 1.0 : kernelCos(x, 0); // |x| < 2^-27·√2
        return SIN_COS;
    }
    if (ix >= 0x7ff00000) { SIN_COS[0] = SIN_COS[1] = NaN; return SIN_COS; }
    const n = remPio2(x);
    const sk = kernelSin(RED[0], RED[1], 1), ck = kernelCos(RED[0], RED[1]);
    switch (n & 3) {
        case 0: SIN_COS[0] = sk; SIN_COS[1] = ck; break;
        case 1: SIN_COS[0] = ck; SIN_COS[1] = -sk; break;
        case 2: SIN_COS[0] = -sk; SIN_COS[1] = -ck; break;
        default: SIN_COS[0] = -ck; SIN_COS[1] = sk;
    }
    return SIN_COS;
}

/** {@link sinCos}'s answer: `[sin x, cos x]`. */
const SIN_COS = new Float64Array(2);

/**
 * tan x, the same to the bit in every engine.
 * @internal
 */
export function tan(x: number): number {
    const ix = hiWord(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) return kernelTan(x, 0, 1);
    if (ix >= 0x7ff00000) return NaN;
    const n = remPio2(x);
    return kernelTan(RED[0], RED[1], 1 - ((n & 1) << 1));
}

// ---------------------------------------------------------------------------
// atan, atan2

const ATANHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
const ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [
    3.33333333333329318027e-01, -1.99999999998764832476e-01,
    1.42857142725034663711e-01, -1.11111104054623557880e-01,
    9.09088713343650656196e-02, -7.69187620504482999495e-02,
    6.66107313738753120669e-02, -5.83357013379057348645e-02,
    4.97687799461593236017e-02, -3.65315727442169155270e-02,
    1.62858201153657823623e-02,
];

/**
 * atan x, the same to the bit in every engine.
 * @internal
 */
export function atan(x: number): number {
    const hx = hiWord(x);
    const ix = hx & 0x7fffffff;
    let id: number;
    if (ix >= 0x44100000) { // |x| ≥ 2^66
        if (ix > 0x7ff00000 || (ix === 0x7ff00000 && loWord(x) !== 0)) return x + x; // NaN
        return hx > 0 ? ATANHI[3] + ATANLO[3] : -ATANHI[3] - ATANLO[3];
    }
    if (ix < 0x3fdc0000) { // |x| < 0.4375
        if (ix < 0x3e400000) return x; // |x| < 2^-27
        id = -1;
    } else {
        x = Math.abs(x);
        if (ix < 0x3ff30000) { // |x| < 1.1875
            if (ix < 0x3fe60000) { id = 0; x = (2.0 * x - 1.0) / (2.0 + x); }
            else { id = 1; x = (x - 1.0) / (x + 1.0); }
        } else if (ix < 0x40038000) { // |x| < 2.4375
            id = 2; x = (x - 1.5) / (1.0 + 1.5 * x);
        } else {
            id = 3; x = -1.0 / x;
        }
    }
    const z = x * x;
    const w = z * z;
    const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    if (id < 0) return x - x * (s1 + s2);
    const r = ATANHI[id] - ((x * (s1 + s2) - ATANLO[id]) - x);
    return hx < 0 ? -r : r;
}

const PI = 3.1415926535897931160E+00;
const PI_LO = 1.2246467991473532e-16;
const PI_O_2 = 1.5707963267948965580E+00;
const PI_O_4 = 7.8539816339744827900E-01;

/**
 * atan2(y, x), the same to the bit in every engine.
 * @internal
 */
export function atan2(y: number, x: number): number {
    if (x !== x || y !== y) return NaN;
    const hx = hiWord(x); const ix = hx & 0x7fffffff; const lx = loWord(x);
    const hy = hiWord(y); const iy = hy & 0x7fffffff; const ly = loWord(y);
    if (((hx - 0x3ff00000) | lx) === 0) return atan(y); // x = 1
    const m = ((hy >> 31) & 1) | ((hx >> 30) & 2); // 2·sign(x) + sign(y)
    if ((iy | ly) === 0) { // y = ±0
        switch (m) {
            case 0: case 1: return y;
            case 2: return PI;
            default: return -PI;
        }
    }
    if ((ix | lx) === 0) return hy < 0 ? -PI_O_2 : PI_O_2; // x = ±0
    if (ix === 0x7ff00000) { // x = ±∞
        if (iy === 0x7ff00000) {
            switch (m) {
                case 0: return PI_O_4;
                case 1: return -PI_O_4;
                case 2: return 3.0 * PI_O_4;
                default: return -3.0 * PI_O_4;
            }
        }
        switch (m) {
            case 0: return 0;
            case 1: return -0;
            case 2: return PI;
            default: return -PI;
        }
    }
    if (iy === 0x7ff00000) return hy < 0 ? -PI_O_2 : PI_O_2;
    const k = (iy - ix) >> 20;
    let z: number;
    if (k > 60) { z = PI_O_2 + 0.5 * PI_LO; return hy < 0 ? -z : z; } // |y/x| > 2^60 (FreeBSD: m &= 1)
    else if (hx < 0 && k < -60) z = 0.0; // |y|/x < -2^60
    else z = atan(Math.abs(y / x));
    switch (m) {
        case 0: return z;
        case 1: return -z;
        case 2: return PI - (z - PI_LO);
        default: return (z - PI_LO) - PI;
    }
}

// ---------------------------------------------------------------------------
// asin, acos

const PIO2_HI = 1.57079632679489655800e+00;
const PIO2_LO = 6.12323399573676603587e-17;
const PIO4_HI = 7.85398163397448278999e-01;
const PS0 = 1.66666666666666657415e-01;
const PS1 = -3.25565818622400915405e-01;
const PS2 = 2.01212532134862925881e-01;
const PS3 = -4.00555345006794114027e-02;
const PS4 = 7.91534994289814532176e-04;
const PS5 = 3.47933107596021167570e-05;
const QS1 = -2.40339491173441421878e+00;
const QS2 = 2.02094576023350569471e+00;
const QS3 = -6.88283971605453293030e-01;
const QS4 = 7.70381505559019352791e-02;

function asinP(t: number): number { return t * (PS0 + t * (PS1 + t * (PS2 + t * (PS3 + t * (PS4 + t * PS5))))); }
function asinQ(t: number): number { return 1.0 + t * (QS1 + t * (QS2 + t * (QS3 + t * QS4))); }

/**
 * asin x, the same to the bit in every engine.
 * @internal
 */
export function asin(x: number): number {
    const hx = hiWord(x);
    const ix = hx & 0x7fffffff;
    if (ix >= 0x3ff00000) { // |x| ≥ 1
        if (((ix - 0x3ff00000) | loWord(x)) === 0) return x * PIO2_HI + x * PIO2_LO;
        return NaN;
    }
    if (ix < 0x3fe00000) { // |x| < 0.5
        if (ix < 0x3e400000) return x; // |x| < 2^-27
        const t = x * x;
        return x + x * (asinP(t) / asinQ(t));
    }
    const w = 1.0 - Math.abs(x);
    let t = w * 0.5;
    let p = asinP(t);
    let q = asinQ(t);
    const s = Math.sqrt(t);
    if (ix >= 0x3FEF3333) { // |x| > 0.975
        t = PIO2_HI - (2.0 * (s + s * (p / q)) - PIO2_LO);
    } else {
        const w0 = withLoWord(s, 0);
        const c = (t - w0 * w0) / (s + w0);
        const r = p / q;
        p = 2.0 * s * r - (PIO2_LO - 2.0 * c);
        q = PIO4_HI - 2.0 * w0;
        t = PIO4_HI - (p - q);
    }
    return hx > 0 ? t : -t;
}

/**
 * acos x, the same to the bit in every engine.
 * @internal
 */
export function acos(x: number): number {
    const hx = hiWord(x);
    const ix = hx & 0x7fffffff;
    if (ix >= 0x3ff00000) { // |x| ≥ 1
        if (((ix - 0x3ff00000) | loWord(x)) === 0) return hx > 0 ? 0.0 : PI + 2.0 * PIO2_LO;
        return NaN;
    }
    if (ix < 0x3fe00000) { // |x| < 0.5
        if (ix <= 0x3c600000) return PIO2_HI + PIO2_LO; // |x| < 2^-57
        const z = x * x;
        const r = asinP(z) / asinQ(z);
        return PIO2_HI - (x - (PIO2_LO - x * r));
    }
    if (hx < 0) { // x < -0.5
        const z = (1.0 + x) * 0.5;
        const s = Math.sqrt(z);
        const r = asinP(z) / asinQ(z);
        const w = r * s - PIO2_LO;
        return PI - 2.0 * (s + w);
    }
    const z = (1.0 - x) * 0.5; // x > 0.5
    const s = Math.sqrt(z);
    const df = withLoWord(s, 0);
    const c = (z - df * df) / (s + df);
    const r = asinP(z) / asinQ(z);
    const w = r * s + c;
    return 2.0 * (df + w);
}

// ---------------------------------------------------------------------------
// cbrt (FreeBSD s_cbrt.c)

const B1 = 715094163; // (1023 − 1023/3 − 0.03306235651)·2^20
const B2 = 696219795; // (1023 − 1023/3 − 54/3 − 0.03306235651)·2^20
const P0 = 1.87595182427177009643;
const P1 = -1.88497979543377169875;
const P2 = 1.6214297201053545;
const P3 = -0.758397934778766047437;
const P4 = 0.145996192886612446982;

/**
 * ∛x, the same to the bit in every engine.
 * @internal
 */
export function cbrt(x: number): number {
    let hx = hiWord(x);
    const sign = hx & 0x80000000;
    hx &= 0x7fffffff;
    if (hx >= 0x7ff00000) return x + x; // NaN, ±∞
    let t: number;
    if (hx < 0x00100000) { // zero or subnormal
        if ((hx | loWord(x)) === 0) return x;
        t = x * 18014398509481984.0; // 2^54
        const high = hiWord(t) & 0x7fffffff;
        t = fromWords(sign | (((high / 3) | 0) + B2), 0);
    } else {
        t = fromWords(sign | (((hx / 3) | 0) + B1), 0);
    }
    // A polynomial approximation of 1/∛r to 23 bits.
    let r = (t * t) * (t / x);
    t = t * ((P0 + r * (P1 + r * P2)) + ((r * r) * r) * (P3 + r * P4));
    // Round t away from zero to 23 bits.
    F64[0] = t;
    let lo = U32[0];
    let hi = U32[1];
    lo = (lo + 0x80000000) >>> 0;
    if (lo < 0x80000000) hi = (hi + 1) >>> 0;
    t = fromWords(hi, lo & 0xc0000000);
    // One step of Newton-Raphson iteration to 53 bits.
    const s = t * t;
    r = x / s;
    const w = t + t;
    r = (r - t) / (w + r);
    return t + t * r;
}

