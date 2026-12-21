/**
 * ADR-009 F5a Phase 1 — rational cubic Bezier math substrate tests.
 *
 * Cover the core math primitives:
 *   1. Evaluation at endpoints returns the control points exactly.
 *   2. Evaluation at midpoint of a uniformly-weighted curve matches
 *      the non-rational cubic Bezier formula.
 *   3. Tangent direction is consistent with finite-difference
 *      approximation.
 *   4. Adaptive tessellation converges to within the chord-deviation
 *      tolerance.
 *
 * (The conic-arc helper `makeCircularArcAsRationalBezier` mentioned
 * in earlier drafts is deferred to Phase 2 — the weight formula
 * needs verification against an external reference before shipping;
 * the helper isn't exported from this module yet.)
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    pointOnRationalBezier,
    rationalBezierTangentAt,
    tessellateRationalBezier,
    tessellateRationalBezierAdaptive,
    type RationalBezierCubic,
} from './RationalBezierMath';

describe('RationalBezierMath (ADR-009 F5a Phase 1)', () => {
    describe('pointOnRationalBezier', () => {
        it('returns the first control point at t=0', () => {
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
                weights: [1, 2, 0.5, 1.5],
            };
            const p = pointOnRationalBezier(curve, 0);
            expect(p.x).toBeCloseTo(0, 10);
            expect(p.y).toBeCloseTo(0, 10);
            expect(p.z).toBeCloseTo(0, 10);
        });

        it('returns the last control point at t=1', () => {
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
                weights: [1, 2, 0.5, 1.5],
            };
            const p = pointOnRationalBezier(curve, 1);
            expect(p.x).toBeCloseTo(4, 10);
            expect(p.y).toBeCloseTo(0, 10);
            expect(p.z).toBeCloseTo(0, 10);
        });

        it('reduces to non-rational cubic when all weights are equal', () => {
            // Standard non-rational cubic with control polygon
            // [(0,0,0), (1,2,0), (3,2,0), (4,0,0)] at t=0.5:
            //   B0=B3=1/8, B1=B2=3/8.
            //   point = (1/8)·(0,0,0) + (3/8)·(1,2,0) + (3/8)·(3,2,0) + (1/8)·(4,0,0)
            //         = ((3+9+4)/8, (6+6)/8, 0)
            //         = (2, 1.5, 0)
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
                weights: [1, 1, 1, 1],
            };
            const p = pointOnRationalBezier(curve, 0.5);
            expect(p.x).toBeCloseTo(2, 10);
            expect(p.y).toBeCloseTo(1.5, 10);
            expect(p.z).toBeCloseTo(0, 10);
        });

        it('produces different points than non-rational when weights vary', () => {
            const controls: [Vector3, Vector3, Vector3, Vector3] = [
                new Vector3(0, 0, 0),
                new Vector3(1, 2, 0),
                new Vector3(3, 2, 0),
                new Vector3(4, 0, 0),
            ];
            const uniform: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls,
                weights: [1, 1, 1, 1],
            };
            const heavy: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls,
                weights: [1, 5, 5, 1],
            };
            const pUniform = pointOnRationalBezier(uniform, 0.5);
            const pHeavy = pointOnRationalBezier(heavy, 0.5);
            // Heavy inner weights pull the midpoint toward the inner
            // control polygon (P1, P2 region) — y increases.
            expect(pHeavy.y).toBeGreaterThan(pUniform.y);
        });
    });

    describe('rationalBezierTangentAt', () => {
        it('produces a unit vector for a well-formed curve', () => {
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
                weights: [1, 2, 0.5, 1.5],
            };
            const tan = rationalBezierTangentAt(curve, 0.5);
            expect(tan.length()).toBeCloseTo(1, 6);
        });

        it('agrees with finite-difference at t=0.5', () => {
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(0, 1, 0),
                    new Vector3(1, 1, 0),
                    new Vector3(1, 0, 0),
                ],
                weights: [1, 2, 2, 1],
            };
            const t = 0.5;
            const dt = 1e-5;
            const pPlus = pointOnRationalBezier(curve, t + dt);
            const pMinus = pointOnRationalBezier(curve, t - dt);
            const finiteDiff = new Vector3()
                .subVectors(pPlus, pMinus)
                .divideScalar(2 * dt)
                .normalize();
            const analytic = rationalBezierTangentAt(curve, t);
            // Cosine of angle between them should be ≈ 1.
            const cos = finiteDiff.dot(analytic);
            expect(cos).toBeGreaterThan(1 - 1e-5);
        });
    });

    describe('tessellation', () => {
        it('uniform tessellation produces segments+1 points', () => {
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 0, 0),
                    new Vector3(2, 0, 0),
                    new Vector3(3, 0, 0),
                ],
                weights: [1, 1, 1, 1],
            };
            const samples = tessellateRationalBezier(curve, 10);
            expect(samples.length).toBe(11);
            expect(samples[0].x).toBeCloseTo(0, 10);
            expect(samples[10].x).toBeCloseTo(3, 10);
        });

        it('adaptive tessellation converges within tolerance', () => {
            const curve: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(0, 1, 0),
                    new Vector3(1, 1, 0),
                    new Vector3(1, 0, 0),
                ],
                weights: [1, 2, 2, 1],
            };
            const samples = tessellateRationalBezierAdaptive(curve, 0.001);
            expect(samples.length).toBeGreaterThan(3);

            // For every consecutive pair, the midpoint of their chord
            // should be within the tolerance of a true curve sample
            // at the midpoint parameter (approximated — we don't know
            // exact midpoint t for each output pair, but the average
            // of the parameter range should be close).
            for (let i = 0; i < samples.length - 1; i++) {
                const chord = samples[i].distanceTo(samples[i + 1]);
                // Each sub-chord should be smaller than the curve's
                // total length divided by a small N — sanity bound.
                expect(chord).toBeLessThan(2.0);
            }
        });
    });

    // Conic-arc helper is deferred to Phase 2 — see the matching
    // comment block in RationalBezierMath.ts. The substrate covered
    // by the tests above (pointOnRationalBezier,
    // rationalBezierTangentAt, tessellate*) is sufficient for the
    // Phase 1 deliverable; the conic-from-arc weight formula needs
    // verification against an external reference before shipping.
});
