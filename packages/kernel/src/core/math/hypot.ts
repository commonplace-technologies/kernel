/**
 * `Math.hypot` of two and of three numbers, the same to the bit as V8's
 * (its Torque builtin: each magnitude scaled by the largest, the squares
 * summed with Kahan compensation, the root scaled back), written out so
 * that a call allocates nothing.
 *
 * V8's `Math.hypot` takes its arguments as a list and copies their
 * magnitudes into a new array on every call. The kernel calls it in its
 * innermost loops (distances, lengths, normals), and those arrays were
 * the largest single source of short-lived garbage in a STEP read
 * (NIST corpus, 2026-12-09: about 4% of every byte allocated). These two
 * functions are about four times faster and allocate nothing.
 *
 * They also fix the result where the language does not: ECMAScript leaves
 * `Math.hypot`'s rounding to the engine, so another engine may round it
 * differently. These give V8's value in every engine and in a port to
 * another language, which a distance compared against a tolerance needs
 * to decide the same way everywhere (ADR-037, the portability seams).
 *
 * `hypot.test.ts` checks them against `Math.hypot` bit for bit, edge
 * values (zeros, subnormals, infinities, NaN) included.
 * @module
 */

/**
 * `Math.hypot(a, b)`, the same to the bit, allocating nothing.
 * @internal
 */
export function hypot2(a: number, b: number): number {
    if (a !== a || b !== b) return Math.abs(a) === Infinity || Math.abs(b) === Infinity ? Infinity : NaN;
    a = Math.abs(a); b = Math.abs(b);
    let max = a > 0 ? a : 0;
    if (b > max) max = b;
    if (max === Infinity) return Infinity;
    if (max === 0) return 0;
    let sum = 0, comp = 0, n: number, s: number, p: number;
    n = a / max; s = n * n - comp; p = sum + s; comp = (p - sum) - s; sum = p;
    n = b / max; s = n * n - comp; p = sum + s; sum = p;
    return Math.sqrt(sum) * max;
}

/**
 * `Math.hypot(a, b, c)`, the same to the bit, allocating nothing.
 * @internal
 */
export function hypot3(a: number, b: number, c: number): number {
    if (a !== a || b !== b || c !== c) {
        return Math.abs(a) === Infinity || Math.abs(b) === Infinity || Math.abs(c) === Infinity ? Infinity : NaN;
    }
    a = Math.abs(a); b = Math.abs(b); c = Math.abs(c);
    let max = a > 0 ? a : 0;
    if (b > max) max = b;
    if (c > max) max = c;
    if (max === Infinity) return Infinity;
    if (max === 0) return 0;
    let sum = 0, comp = 0, n: number, s: number, p: number;
    n = a / max; s = n * n - comp; p = sum + s; comp = (p - sum) - s; sum = p;
    n = b / max; s = n * n - comp; p = sum + s; comp = (p - sum) - s; sum = p;
    n = c / max; s = n * n - comp; p = sum + s; sum = p;
    return Math.sqrt(sum) * max;
}
