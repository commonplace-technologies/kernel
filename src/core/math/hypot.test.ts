import { describe, expect, it } from 'vitest';
import { hypot2, hypot3 } from './hypot';

/** A deterministic stream of doubles: wide exponents, raw bit patterns and the edge values. */
function* doubles(seed: number, n: number): Generator<number> {
    let s = seed >>> 0;
    const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s; };
    const f = new Float64Array(1), u = new Uint32Array(f.buffer);
    const edges = [0, -0, 1, -1, Infinity, -Infinity, NaN, 5e-324, -5e-324, 1.7976931348623157e308, 2 ** -1022, 1e-300, 1e300];
    for (let i = 0; i < n; i++) {
        const k = next() % 10;
        if (k < 3) yield ((next() / 2 ** 32) - 0.5) * 10 ** ((next() % 41) - 20);
        else if (k < 5) { u[0] = next(); u[1] = next(); yield f[0]; }
        else if (k < 6) yield edges[next() % edges.length];
        else yield ((next() / 2 ** 32) - 0.5) * 1000;
    }
}

describe('hypot2 / hypot3', () => {
    it('equal Math.hypot to the bit', () => {
        const xs = [...doubles(12345, 600_000)];
        let mismatches = 0;
        for (let i = 0; i + 2 < xs.length; i += 3) {
            const [a, b, c] = [xs[i], xs[i + 1], xs[i + 2]];
            if (!Object.is(hypot3(a, b, c), Math.hypot(a, b, c))) mismatches++;
            if (!Object.is(hypot2(a, b), Math.hypot(a, b))) mismatches++;
            if (!Object.is(hypot2(c, a), Math.hypot(c, a))) mismatches++;
        }
        expect(mismatches).toBe(0);
    });

    it('on the edge values', () => {
        const edges = [0, -0, 1, -3, Infinity, -Infinity, NaN, 5e-324, 1.7976931348623157e308];
        for (const a of edges) for (const b of edges) {
            expect(Object.is(hypot2(a, b), Math.hypot(a, b))).toBe(true);
            for (const c of edges) expect(Object.is(hypot3(a, b, c), Math.hypot(a, b, c))).toBe(true);
        }
    });
});
