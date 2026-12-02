/**
 * ADR-131 — a parabola's and a hyperbola's run between an edge's vertices
 * as exact rational quadratics (`stepEdgeConics.ts`). The files that use
 * them, and a solid's void given turned over, are read in
 * a host test.
 */
import { describe, expect, it } from 'vitest';
import { nurbsCurvePoint, type ImportNurbsCurve } from '../importNurbs';
import type { Vec3 } from '../ImportIR';
import { hyperbolaRun, parabolaRun } from './stepEdgeConics';
import type { Frame } from './stepGeometry';

const XY: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const samples = (c: ImportNurbsCurve, n = 64): Vec3[] => Array.from({ length: n + 1 }, (_, i) => nurbsCurvePoint(c, c.knots[0] + ((c.knots[c.knots.length - 1] - c.knots[0]) * i) / n));

describe('a parabola or hyperbola edge, exactly', () => {
    it('a parabola run is one quadratic Bézier on the curve, end to end', () => {
        const a = 1.5, P = (u: number): Vec3 => [a * u * u, 2 * a * u, 0];
        const { nurbs } = parabolaRun(XY, a, P(-2), P(3), true, () => {});
        expect(nurbs.degree).toBe(2);
        const pts = samples(nurbs);
        expect(pts[0]).toEqual(P(-2));
        expect(pts[pts.length - 1]).toEqual(P(3));
        for (const p of pts) expect(Math.abs(p[0] - (p[1] * p[1]) / (4 * a))).toBeLessThan(1e-12);
    });

    it('a hyperbola run is rational quadratic pieces on its branch, end to end, either way', () => {
        const a = 2, b = 0.5, P = (u: number): Vec3 => [a * Math.cosh(u), b * Math.sinh(u), 0];
        for (const [u0, u1, same] of [[-2.5, 1, true], [2, -0.5, false]] as const) {
            const { nurbs } = hyperbolaRun(XY, a, b, P(u0), P(u1), same, () => {});
            const pts = samples(nurbs, 256);
            for (let k = 0; k < 3; k++) {
                expect(pts[0][k]).toBeCloseTo(P(u0)[k], 12);
                expect(pts[pts.length - 1][k]).toBeCloseTo(P(u1)[k], 12);
            }
            for (const p of pts) {
                expect(p[0]).toBeGreaterThan(0);
                expect(Math.abs((p[0] / a) ** 2 - (p[1] / b) ** 2 - 1)).toBeLessThan(1e-10);
            }
        }
    });

    it('an edge running against its open curve is refused, typed', () => {
        const P = (u: number): Vec3 => [u * u, 2 * u, 0];
        expect(() => parabolaRun(XY, 1, P(1), P(-1), true, () => {})).toThrow(/running against its open curve/);
    });
});
