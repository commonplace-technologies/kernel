import { describe, expect, it } from 'vitest';
import { denseRank } from './DenseRank';
import { newtonStepRows, projectRows, type RowPatternCache, type SparseRow } from './SparseRows';

/** `J x` for sparse rows. */
function apply(rows: readonly SparseRow[], x: Float64Array): number[] {
    return rows.map((row) => row.at.reduce((s, c, i) => s + row.d[i] * x[c], 0));
}

describe('sparse rows', () => {
    // The solve is damped by UNIT_ZERO of the largest row, so answers are
    // exact to about 1e-11, not to rounding.
    // Two constraints on four variables: x0 + x1 = 0 and x2 − 2 x3 = 0.
    const rows: SparseRow[] = [
        { at: [0, 1], d: [1, 1] },
        { at: [2, 3], d: [1, -2] },
    ];

    it('projects a change onto the motions that keep the constraints', () => {
        const cache: RowPatternCache = {};
        const g = Float64Array.from([1, 0, 0, 1]);
        const free = projectRows(rows, g, cache);
        for (const v of apply(rows, free)) expect(Math.abs(v)).toBeLessThan(1e-10);
        // The removed part is across the constraints: g − free is in the span of Jᵀ.
        expect(free[0]).toBeCloseTo(0.5, 10);
        expect(free[1]).toBeCloseTo(-0.5, 10);
        expect(free[2]).toBeCloseTo(0.4, 10);
        expect(free[3]).toBeCloseTo(0.2, 10);
        expect(cache.solver).toBeDefined();
    });

    it('takes a least-norm Newton-Raphson step onto linear constraints in one step', () => {
        const cache: RowPatternCache = {};
        const x = Float64Array.from([1, 2, 3, 4]);
        newtonStepRows(rows, apply(rows, x), x, cache);
        for (const v of apply(rows, x)) expect(Math.abs(v)).toBeLessThan(1e-10);
        // Least norm: x moved by Jᵀ y only, so x0 − x1 is unchanged.
        expect(x[0] - x[1]).toBeCloseTo(-1, 10);
    });

    it('reuses the solver while the pattern holds', () => {
        const cache: RowPatternCache = {};
        projectRows(rows, Float64Array.from([1, 0, 0, 0]), cache);
        const first = cache.solver;
        projectRows(rows, Float64Array.from([0, 1, 0, 0]), cache);
        expect(cache.solver).toBe(first);
    });
});

describe('denseRank', () => {
    it('counts independent rows', () => {
        // Row 3 = row 1 + row 2.
        const m = Float64Array.from([1, 0, 2, 0, 1, 3, 1, 1, 5]);
        expect(denseRank(m, 3, 3)).toBe(2);
        expect(denseRank(Float64Array.from([0, 0, 0, 0]), 2, 2)).toBe(0);
        expect(denseRank(Float64Array.from([1, 0, 0, 1]), 2, 2)).toBe(2);
    });
});
