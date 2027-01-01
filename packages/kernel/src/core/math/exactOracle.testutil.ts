/**
 * An exact oracle for the property tests: every finite double is an
 * integer times 2^-1074, so scaling by 2^1074 turns doubles into BigInt
 * integers whose sums, differences and products are exact.
 */

/**
 * The double `x` times 2^1074, exactly.
 * @internal
 */
export function exact(x: number): bigint {
    if (!Number.isFinite(x)) throw new Error(`exact: ${x} is not finite`);
    if (x === 0) return 0n;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    const bits = view.getBigUint64(0);
    const sign = bits >> 63n ? -1n : 1n;
    const biased = Number((bits >> 52n) & 0x7ffn);
    const fraction = bits & 0xfffffffffffffn;
    // value = mantissa · 2^(biased − 1075), biased 0 being subnormal (exponent of biased 1).
    const mantissa = biased === 0 ? fraction : fraction | (1n << 52n);
    const shift = BigInt((biased === 0 ? 1 : biased) - 1075 + 1074);
    return sign * (mantissa << shift);
}

/**
 * The sum of doubles, exactly (scaled as {@link exact}).
 * @internal
 */
export const exactSum = (xs: readonly number[]): bigint => xs.reduce((s, x) => s + exact(x), 0n);

/**
 * The sign of a BigInt: -1, 0 or 1.
 * @internal
 */
export const signOf = (v: bigint): -1 | 0 | 1 => (v > 0n ? 1 : v < 0n ? -1 : 0);

/**
 * The sign of the 2 × 2 orientation determinant of three plane points, exactly.
 * @internal
 */
export function exactOrient2d(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): -1 | 0 | 1 {
    const [ax, ay, bx, by, cx, cy] = [a[0], a[1], b[0], b[1], c[0], c[1]].map(exact);
    return signOf((ax - cx) * (by - cy) - (ay - cy) * (bx - cx));
}

/**
 * The sign of the 3 × 3 orientation determinant of four points, exactly.
 * @internal
 */
export function exactOrient3d(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]): -1 | 0 | 1 {
    const [A, B, C] = [a, b, c].map((p) => p.map((v, i) => exact(v) - exact(d[i])));
    const det = A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0]);
    return signOf(det);
}
