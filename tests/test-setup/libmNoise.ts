/**
 * The last-bit check (docs/PORTABILITY.md, "The transcendental functions"):
 * every result of the kernel's own sine, cosine, arctangent and the rest
 * (`packages/kernel/src/core/math/fdlibm.ts`) moved by one unit in the last
 * place, up or down, as another engine's library might round it. A decision
 * that changes under it is one Safari and Chrome could make differently had
 * the kernel used the engine's `Math`.
 *
 * Loaded only when `KERNEL_LIBM_NOISE` is set (`seed` or `seed:fraction`,
 * e.g. `1` or `2:0.05`); the nightly workflow runs the integration and
 * Boolean suites under it. Results every library gets exactly (whole
 * numbers, ±π, ±π/2) are left alone, and sine and cosine stay in [−1, 1].
 */
import { vi } from 'vitest';

vi.mock('../../packages/kernel/src/core/math/fdlibm', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../packages/kernel/src/core/math/fdlibm')>();
    const [seedText, fractionText] = (process.env.KERNEL_LIBM_NOISE ?? '1').split(':');
    const seed = Number(seedText) | 0;
    const fraction = fractionText === undefined ? 1 : Number(fractionText);
    const f64 = new Float64Array(1);
    const u32 = new Uint32Array(f64.buffer);
    const mix = (h: number, x: number): number => {
        f64[0] = x;
        h = Math.imul(h ^ u32[0], 0x9e3779b1);
        h = Math.imul(h ^ u32[1], 0x85ebca6b);
        return h ^ (h >>> 15);
    };
    const nudge = (x: number, up: boolean): number => {
        f64[0] = x;
        // A step of the 64-bit pattern away from or toward zero.
        const away = up === x > 0;
        if (away) { u32[0] = (u32[0] + 1) >>> 0; if (u32[0] === 0) u32[1] = (u32[1] + 1) >>> 0; }
        else { if (u32[0] === 0) u32[1] = (u32[1] - 1) >>> 0; u32[0] = (u32[0] - 1) >>> 0; }
        return f64[0];
    };
    const wrap = (name: string, fn: (...a: number[]) => number) => (...args: number[]): number => {
        const r = fn(...args);
        if (!Number.isFinite(r) || r === 0 || Number.isInteger(r) || Math.abs(r) === Math.PI || Math.abs(r) === Math.PI / 2) return r;
        let h = Math.imul(seed + 1, 0x27d4eb2d);
        for (const x of args) h = mix(h, x);
        if ((h >>> 0) / 4294967296 >= fraction) return r;
        const v = nudge(r, ((h >>> 8) & 1) === 1);
        if ((name === 'sin' || name === 'cos') && Math.abs(v) > 1) return r;
        return v;
    };
    const out: Record<string, unknown> = {};
    for (const [name, fn] of Object.entries(real)) out[name] = typeof fn === 'function' ? wrap(name, fn as (...a: number[]) => number) : fn;
    // `sinCos` answers in an array: each half moved as `sin` and `cos` move.
    const sinCos = new Float64Array(2);
    const noisySin = out.sin as (x: number) => number, noisyCos = out.cos as (x: number) => number;
    out.sinCos = (x: number): Float64Array => { sinCos[0] = noisySin(x); sinCos[1] = noisyCos(x); return sinCos; };
    return out;
});
