/**
 * A B-spline's knots from a STEP file that states one value several times
 * in a row (`expandKnots`).
 */
import { describe, expect, it } from 'vitest';
import { expandKnots } from './stepGeometry';

describe('expandKnots, a value stated more than once in a row', () => {
    it('inside the domain is several knots rounded onto each other, set apart evenly (ABC 0007 00072779)', () => {
        const knots = expandKnots('B_SPLINE_CURVE', [4, 2, 2, 2, 4], [-4e-7, 0, 0, 0, 4e-7], 10, 3);
        expect(knots).toHaveLength(14);
        const want = [-4, -4, -4, -4, -2, -2, 0, 0, 2, 2, 4, 4, 4, 4];
        for (const [i, k] of knots.entries()) expect(k).toBeCloseTo(want[i] * 1e-7, 18);
        // No knot is held more than the degree: the curve is one piece.
        for (const k of new Set(knots.slice(4, -4))) expect(knots.filter((x) => x === k).length).toBeLessThanOrEqual(3);
    });

    it('at an end, or no more than the degree in all, is left as stated', () => {
        expect(expandKnots('B_SPLINE_CURVE', [4, 3, 4], [0, 0, 1], 7, 3)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
        expect(expandKnots('B_SPLINE_CURVE', [4, 1, 1, 4], [0, 0.5, 0.5, 1], 6, 3)).toEqual([0, 0, 0, 0, 0.5, 0.5, 1, 1, 1, 1]);
    });
});
