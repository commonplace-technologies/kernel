import { describe, expect, it } from 'vitest';
import { decidedBernsteinRoots, evalBernstein } from './BernsteinEval';
import { bernsteinRoots } from './CurveSurfaceSolve';

/** The general de Casteljau loop, as `evalBernstein` reads every degree past 3. */
function loopDeCasteljau(c: readonly number[], s: number): number {
    const r = 1 - s;
    const b = c.slice();
    for (let k = b.length - 1; k > 0; k--) for (let i = 0; i < k; i++) b[i] = r * b[i] + s * b[i + 1];
    return b[0];
}

describe('evalBernstein', () => {
    it('reads degrees 1 to 3 bit for bit as the general loop', () => {
        let seed = 12345;
        const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        for (let n = 2; n <= 4; n++) {
            for (let trial = 0; trial < 2000; trial++) {
                const c = Array.from({ length: n }, () => (rand() - 0.5) * Math.pow(10, Math.floor(rand() * 12) - 6));
                const s = trial % 10 === 0 ? [0, 1, 0.5, 1e-17, 1 - 1e-16][trial % 5] : rand();
                expect(Object.is(evalBernstein(c, s), loopDeCasteljau(c, s))).toBe(true);
            }
        }
    });

    it('decides a one-crossing or rootless polynomial as the general search would', () => {
        expect(decidedBernsteinRoots([1, 2, 3, 4], 0)).toEqual({ roots: [], exhausted: false });
        expect(decidedBernsteinRoots([1, -2, 3, -4], 0)).toBeNull();
        expect(decidedBernsteinRoots([1, 0, -1], 0)).toBeNull();
        const one = decidedBernsteinRoots([-1, -0.5, 0.25, 2], 0)!;
        expect(one.roots).toHaveLength(1);
        const s = one.roots[0].s;
        expect(Math.sign(evalBernstein([-1, -0.5, 0.25, 2], s - 1e-12))).toBe(-1);
        expect(Math.sign(evalBernstein([-1, -0.5, 0.25, 2], s + 1e-12))).toBe(1);
        // bernsteinRoots hands the decided answer back unchanged.
        expect(bernsteinRoots([-1, -0.5, 0.25, 2], 0)).toEqual(one);
    });
});
