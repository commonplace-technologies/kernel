/**
 * The two 32-bit halves of a double, as fdlibm reads and writes them
 * (`__HI`, `__LO`), for `fdlibm.ts` and `fdlibmExpLog.ts`.
 *
 * Every JavaScript engine the kernel runs on stores a Float64Array
 * little-endian; the check below makes a big-endian engine fail loudly at
 * load rather than compute wrong bits.
 * @module
 */

/**
 * One double, viewed as two 32-bit words by {@link U32}.
 * @internal
 */
export const F64 = new Float64Array(1);

/**
 * {@link F64}'s two halves: `U32[0]` the low word, `U32[1]` the high.
 * @internal
 */
export const U32 = new Uint32Array(F64.buffer);

if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) {
    throw new Error('fdlibm.ts reads the halves of a double little-endian; this engine is big-endian.');
}

/**
 * The high 32 bits of x, as a signed integer (fdlibm's `__HI`).
 * @internal
 */
export function hiWord(x: number): number { F64[0] = x; return U32[1] | 0; }

/**
 * The low 32 bits of x, unsigned (fdlibm's `__LO`).
 * @internal
 */
export function loWord(x: number): number { F64[0] = x; return U32[0]; }

/**
 * The double whose high and low words are these.
 * @internal
 */
export function fromWords(hi: number, lo: number): number { U32[1] = hi >>> 0; U32[0] = lo >>> 0; return F64[0]; }

/**
 * x with its low word replaced.
 * @internal
 */
export function withLoWord(x: number, lo: number): number { F64[0] = x; U32[0] = lo >>> 0; return F64[0]; }

/**
 * x with its high word replaced.
 * @internal
 */
export function withHiWord(x: number, hi: number): number { F64[0] = x; U32[1] = hi >>> 0; return F64[0]; }
