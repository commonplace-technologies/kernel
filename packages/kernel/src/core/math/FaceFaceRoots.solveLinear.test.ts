/**
 * `solveLinear` (`FaceFaceRoots.ts`) in its scratch block gives the same
 * bits as the row-array elimination it replaced, on random systems with
 * pivot ties, singular and non-finite entries.
 */
import { describe, expect, it } from 'vitest';
import { solveLinear } from './FaceFaceRoots';

/** The elimination as it was, on row arrays. */
function byRows(M: number[][], r: number[]): number[] | null {
    const n = r.length;
    const a = M.map((row, i) => [...row, r[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(a[i][c]) > Math.abs(a[p][c])) p = i;
        if (!(Math.abs(a[p][c]) > 0) || !Number.isFinite(a[p][c])) return null;
        [a[c], a[p]] = [a[p], a[c]];
        for (let i = c + 1; i < n; i++) {
            const f = a[i][c] / a[c][c];
            for (let j = c; j <= n; j++) a[i][j] -= f * a[c][j];
        }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let s = a[i][n];
        for (let j = i + 1; j < n; j++) s -= a[i][j] * x[j];
        x[i] = s / a[i][i];
    }
    return x.every(Number.isFinite) ? x : null;
}

const bits = (x: number[] | null): string => (x === null ? 'null' : x.map((v) => (Object.is(v, -0) ? '-0' : String(v))).join(','));

describe('solveLinear', () => {
    it('gives the row-array elimination\'s bits on 20,000 random systems of 1 to 5 unknowns', () => {
        let seed = 7;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const entry = (): number => {
            const k = rnd();
            if (k < 0.25) return Math.round(rnd() * 6 - 3); // ties and zeros
            if (k < 0.27) return [Infinity, -Infinity, NaN, -0][Math.floor(rnd() * 4)];
            if (k < 0.35) return (rnd() - 0.5) * 1e-12;
            return (rnd() - 0.5) * 10 ** Math.round(rnd() * 8 - 4);
        };
        for (let t = 0; t < 20_000; t++) {
            const n = 1 + Math.floor(rnd() * 5);
            const M = Array.from({ length: n }, () => Array.from({ length: n }, entry));
            if (rnd() < 0.1 && n > 1) M[n - 1] = M[0].map((v) => 2 * v); // rank-deficient
            const r = Array.from({ length: n }, entry);
            const Mc = M.map((row) => [...row]), rc = [...r];
            expect(bits(solveLinear(M, r))).toBe(bits(byRows(Mc, rc)));
            // The inputs are not written to.
            expect(bits(M.flat())).toBe(bits(Mc.flat()));
        }
    });
});
