/**
 * F5a Phase 2c — conic-arc helper tests.
 *
 * `makeCircularArcAsRationalBezier(radius, sweep)` builds a cubic
 * rational Bezier that EXACTLY represents a circular arc. The
 * construction is:
 *
 *   1. Build the standard quadratic rational Bezier with weights
 *      `(1, cos(sweep/2), 1)` — Piegl & Tiller §1.4 textbook formula
 *      for circles.
 *   2. Degree-elevate to cubic via {@link degreeElevateQuadraticToCubic}
 *      (homogeneous Bezier degree-elevation; exact, not approximate).
 *
 * Tests verify the resulting cubic traces a CIRCLE — every sample
 * point on the curve must satisfy `|P(t) - center| = radius`.
 *
 *   - Endpoints lie exactly on the circle (P(0) and P(1)).
 *   - Many interior samples within `1e-9` of the circle.
 *   - Quarter / half / arbitrary sweeps.
 *   - Different radii.
 *   - Degree-elevation preserves the curve (round-trip same curve).
 *   - Rejection paths (non-positive radius / out-of-range sweep).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    pointOnRationalBezier,
    makeCircularArcAsRationalBezier,
    degreeElevateQuadraticToCubic,
    tessellateRationalBezierAdaptive,
    type RationalBezierQuadratic,
} from './RationalBezierMath';

/**
 * Assert that `point` lies on the circle of given radius centered at
 * origin (XY plane).
 */
function expectOnCircle(point: Vector3, radius: number, tol = 1e-9) {
    expect(Math.abs(point.z)).toBeLessThan(tol);
    const r = Math.sqrt(point.x * point.x + point.y * point.y);
    expect(Math.abs(r - radius)).toBeLessThan(tol);
}

describe('makeCircularArcAsRationalBezier (F5a Phase 2c)', () => {
    it('endpoints lie exactly on the circle for a quarter arc', () => {
        const arc = makeCircularArcAsRationalBezier(5, Math.PI / 2);
        const p0 = pointOnRationalBezier(arc, 0);
        const p1 = pointOnRationalBezier(arc, 1);
        expect(p0.distanceTo(new Vector3(5, 0, 0))).toBeLessThan(1e-9);
        expect(p1.distanceTo(new Vector3(0, 5, 0))).toBeLessThan(1e-9);
    });

    it('midpoint of a quarter arc lies on the circle at the π/4 angle', () => {
        const r = 5;
        const arc = makeCircularArcAsRationalBezier(r, Math.PI / 2);
        const mid = pointOnRationalBezier(arc, 0.5);
        expectOnCircle(mid, r);
        // At the midpoint of a CIRCULAR quarter arc, the angle is π/4.
        const expected = new Vector3(r * Math.cos(Math.PI / 4), r * Math.sin(Math.PI / 4), 0);
        expect(mid.distanceTo(expected)).toBeLessThan(1e-9);
    });

    it('every sample on a quarter arc lies on the circle (16 uniform t)', () => {
        const r = 3;
        const arc = makeCircularArcAsRationalBezier(r, Math.PI / 2);
        for (let i = 0; i <= 16; i++) {
            const t = i / 16;
            const p = pointOnRationalBezier(arc, t);
            expectOnCircle(p, r);
        }
    });

    it('half-circle (sweep π) traces the upper half of the circle', () => {
        const r = 2;
        const arc = makeCircularArcAsRationalBezier(r, Math.PI);
        // Endpoints: (r, 0, 0) → (-r, 0, 0).
        expect(pointOnRationalBezier(arc, 0).distanceTo(new Vector3(r, 0, 0))).toBeLessThan(1e-9);
        expect(pointOnRationalBezier(arc, 1).distanceTo(new Vector3(-r, 0, 0))).toBeLessThan(1e-9);
        // Midpoint: (0, r, 0).
        const mid = pointOnRationalBezier(arc, 0.5);
        expectOnCircle(mid, r);
        expect(mid.distanceTo(new Vector3(0, r, 0))).toBeLessThan(1e-9);
    });

    it('handles arbitrary sweep angles', () => {
        const r = 7;
        for (const sweep of [Math.PI / 8, Math.PI / 3, Math.PI / 2, (2 * Math.PI) / 3, Math.PI]) {
            const arc = makeCircularArcAsRationalBezier(r, sweep);
            for (let i = 0; i <= 8; i++) {
                expectOnCircle(pointOnRationalBezier(arc, i / 8), r, 1e-9);
            }
        }
    });

    it('handles arbitrary radii', () => {
        const sweep = Math.PI / 2;
        for (const r of [0.1, 1, 5, 100, 1000]) {
            const arc = makeCircularArcAsRationalBezier(r, sweep);
            expectOnCircle(pointOnRationalBezier(arc, 0.5), r, r * 1e-12);
        }
    });

    it('rejects non-positive radius', () => {
        expect(() => makeCircularArcAsRationalBezier(0, Math.PI / 2)).toThrowError(/radius/i);
        expect(() => makeCircularArcAsRationalBezier(-1, Math.PI / 2)).toThrowError(/radius/i);
        expect(() => makeCircularArcAsRationalBezier(NaN, Math.PI / 2)).toThrowError(/radius/i);
    });

    it('rejects out-of-range sweep angle', () => {
        expect(() => makeCircularArcAsRationalBezier(1, 0)).toThrowError(/sweepAngle/i);
        expect(() => makeCircularArcAsRationalBezier(1, -0.1)).toThrowError(/sweepAngle/i);
        expect(() => makeCircularArcAsRationalBezier(1, Math.PI + 0.1)).toThrowError(/sweepAngle/i);
        expect(() => makeCircularArcAsRationalBezier(1, NaN)).toThrowError(/sweepAngle/i);
    });

    it('adaptive tessellation converges on the circle', () => {
        const r = 4;
        const arc = makeCircularArcAsRationalBezier(r, Math.PI / 2);
        const samples = tessellateRationalBezierAdaptive(arc, 0.001);
        expect(samples.length).toBeGreaterThan(3);
        for (const s of samples) {
            expectOnCircle(s, r, 1e-9);
        }
    });
});

describe('degreeElevateQuadraticToCubic (F5a Phase 2c)', () => {
    it('preserves endpoints exactly', () => {
        const q: RationalBezierQuadratic = {
            type: 'rational-bezier-quadratic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(2, 0, 0),
            ],
            weights: [1, 2, 1],
        };
        const c = degreeElevateQuadraticToCubic(q);
        // P0 + P3 match exactly.
        expect(c.controls[0].distanceTo(q.controls[0])).toBeLessThan(1e-12);
        expect(c.controls[3].distanceTo(q.controls[2])).toBeLessThan(1e-12);
        expect(c.weights[0]).toBe(q.weights[0]);
        expect(c.weights[3]).toBe(q.weights[2]);
    });

    it('produces a cubic that traces the same curve as the quadratic input', () => {
        const q: RationalBezierQuadratic = {
            type: 'rational-bezier-quadratic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(2, 3, 0),
                new Vector3(4, 0, 0),
            ],
            weights: [1, 0.7, 1.3],
        };
        const c = degreeElevateQuadraticToCubic(q);

        // Sample both at the same parameters; the cubic must produce
        // identical points (exact, since degree-elevation is exact for
        // rational Beziers).
        // We re-derive the quadratic point manually:
        const evalQuad = (t: number) => {
            const s = 1 - t;
            const B0 = s * s, B1 = 2 * s * t, B2 = t * t;
            const wNum = B0 * q.weights[0] + B1 * q.weights[1] + B2 * q.weights[2];
            const px = (B0 * q.weights[0] * q.controls[0].x + B1 * q.weights[1] * q.controls[1].x + B2 * q.weights[2] * q.controls[2].x) / wNum;
            const py = (B0 * q.weights[0] * q.controls[0].y + B1 * q.weights[1] * q.controls[1].y + B2 * q.weights[2] * q.controls[2].y) / wNum;
            const pz = (B0 * q.weights[0] * q.controls[0].z + B1 * q.weights[1] * q.controls[1].z + B2 * q.weights[2] * q.controls[2].z) / wNum;
            return new Vector3(px, py, pz);
        };
        for (let i = 0; i <= 10; i++) {
            const t = i / 10;
            const qPoint = evalQuad(t);
            const cPoint = pointOnRationalBezier(c, t);
            expect(qPoint.distanceTo(cPoint)).toBeLessThan(1e-10);
        }
    });

    it('non-rational input (all weights = 1) elevates to non-rational equivalent', () => {
        const q: RationalBezierQuadratic = {
            type: 'rational-bezier-quadratic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 2, 0),
                new Vector3(2, 0, 0),
            ],
            weights: [1, 1, 1],
        };
        const c = degreeElevateQuadraticToCubic(q);
        expect(c.weights).toEqual([1, 1, 1, 1]);
        // The middle cubic control points are the classical 1/3-2/3
        // mixing of consecutive quadratic controls:
        //   Q'_1 = (1/3) P_0 + (2/3) P_1 = (1/3)·(0,0,0) + (2/3)·(1,2,0)
        //         = (2/3, 4/3, 0)
        //   Q'_2 = (2/3) P_1 + (1/3) P_2 = (2/3)·(1,2,0) + (1/3)·(2,0,0)
        //         = (4/3, 4/3, 0)
        expect(c.controls[1].x).toBeCloseTo(2 / 3, 10);
        expect(c.controls[1].y).toBeCloseTo(4 / 3, 10);
        expect(c.controls[2].x).toBeCloseTo(4 / 3, 10);
        expect(c.controls[2].y).toBeCloseTo(4 / 3, 10);
    });
});
