/**
 * An independent exact oracle for tests of the exact predicates and the
 * kernel decisions built on them: every double is an integer multiple of
 * 2^-1074, so scaling by 2^1100 turns sums and products of doubles into
 * BigInt integer arithmetic, whose sign is the truth.
 */

/**
 * `x · 2^1100`, exactly.
 * @internal
 */
export function big(x: number): bigint {
    if (x === 0) return 0n;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    const bits = view.getBigUint64(0);
    const sign = bits >> 63n ? -1n : 1n;
    const exponent = Number((bits >> 52n) & 0x7ffn);
    let mantissa = bits & ((1n << 52n) - 1n);
    let e = exponent - 1075;
    if (exponent === 0) e = -1074;
    else mantissa |= 1n << 52n;
    return sign * mantissa * (1n << BigInt(e + 1100));
}

/**
 * The sign of a BigInt or number.
 * @internal
 */
export const sgn = (x: bigint | number): -1 | 0 | 1 => (x > 0 ? 1 : x < 0 ? -1 : 0);

/**
 * A small deterministic generator in [0, 1) (so a failure names its case).
 * @internal
 */
export function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}
