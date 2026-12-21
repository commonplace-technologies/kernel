/**
 * ADR-009 F5a Phase 3a — NURBS decomposition tests.
 *
 * Verify `decomposeNurbsToRationalBeziers` against:
 *
 *   1. **Identity case**: a NURBS curve that's already a single
 *      Bezier segment (knot vector `[0,0,0,0,1,1,1,1]`) decomposes
 *      into ONE piece with the same control polygon + weights.
 *   2. **Two-segment NURBS**: knot `[0,0,0,0,0.5,1,1,1,1]` decomposes
 *      into TWO pieces; sampling at parameter `u` along the original
 *      NURBS matches the corresponding piece's evaluation at the
 *      local Bezier parameter.
 *   3. **Three-segment NURBS** with non-uniform internal knots.
 *   4. **Endpoint continuity**: consecutive pieces share an endpoint
 *      (P3 of piece i equals P0 of piece i+1).
 *   5. **Reduction to non-rational**: a NURBS with all weights = 1
 *      decomposes to non-rational-equivalent Beziers (weights still 1
 *      after decomposition).
 *   6. **Rejection paths**: bad degree, weights, knot vector length,
 *      ordering, clamping.
 *
 * The "sampling equivalence" tests directly evaluate a reference NURBS
 * formula (Cox–de Boor recursion) and compare against the piece's
 * `pointOnRationalBezier`. If the decomposition is correct, every
 * point on the NURBS at parameter `u` matches the corresponding
 * Bezier piece's evaluation at the local parameter
 * `t = (u - leftKnot) / (rightKnot - leftKnot)`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    decomposeNurbsToRationalBeziers,
    type NurbsCurveCubic,
} from './NurbsMath';
import { pointOnRationalBezier } from './RationalBezierMath';

/**
 * Reference NURBS evaluation via Cox–de Boor recursion. Returns the
 * point at parameter `u`. Used to validate the decomposition by
 * comparison.
 */
function evaluateNurbs(nurbs: NurbsCurveCubic, u: number): Vector3 {
    const p = nurbs.degree;
    const n = nurbs.controls.length - 1;
    const U = nurbs.knots;

    // Find the knot span containing u.
    let k = -1;
    if (u >= U[n + 1]) {
        k = n;
    } else if (u <= U[p]) {
        k = p;
    } else {
        for (let i = p; i <= n; i++) {
            if (U[i] <= u && u < U[i + 1]) { k = i; break; }
        }
    }
    if (k < 0) throw new Error(`evaluateNurbs: span not found for u=${u}`);

    // Cox–de Boor basis function values N_{i,p}(u) for i = k-p..k.
    // de Boor's recursion: N_{i,0} = 1 if U[i] ≤ u < U[i+1] else 0;
    // N_{i,p} = α·N_{i,p-1} + (1-α)·N_{i+1,p-1} where α = (u-U[i])/(U[i+p]-U[i]).
    const basis: number[] = new Array(p + 1).fill(0);
    basis[0] = 1;
    const left: number[] = new Array(p + 1).fill(0);
    const right: number[] = new Array(p + 1).fill(0);
    for (let j = 1; j <= p; j++) {
        left[j] = u - U[k + 1 - j];
        right[j] = U[k + j] - u;
        let saved = 0;
        for (let r = 0; r < j; r++) {
            const temp = basis[r] / (right[r + 1] + left[j - r]);
            basis[r] = saved + right[r + 1] * temp;
            saved = left[j - r] * temp;
        }
        basis[j] = saved;
    }

    // Rational evaluation: C(u) = Σ N_i w_i P_i / Σ N_i w_i.
    let numX = 0, numY = 0, numZ = 0, den = 0;
    for (let i = 0; i <= p; i++) {
        const idx = k - p + i;
        const w = nurbs.weights[idx];
        const N = basis[i] * w;
        numX += N * nurbs.controls[idx].x;
        numY += N * nurbs.controls[idx].y;
        numZ += N * nurbs.controls[idx].z;
        den += N;
    }
    return new Vector3(numX / den, numY / den, numZ / den);
}

describe('decomposeNurbsToRationalBeziers (ADR-009 F5a Phase 3a)', () => {
    describe('Identity cases', () => {
        it('a single-segment NURBS (knots [0,0,0,0,1,1,1,1]) decomposes to ONE rational Bezier with identical control polygon', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(4, 0, 0),
                ],
                weights: [1, 2, 0.5, 1.5],
                knots: [0, 0, 0, 0, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            expect(pieces.length).toBe(1);
            const piece = pieces[0];
            for (let i = 0; i < 4; i++) {
                expect(piece.controls[i].distanceTo(nurbs.controls[i])).toBeLessThan(1e-10);
                expect(piece.weights[i]).toBeCloseTo(nurbs.weights[i], 10);
            }
        });

        it('non-rational single-segment NURBS (all weights = 1) decomposes to non-rational-equivalent Bezier', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 1, 0),
                    new Vector3(2, 1, 0),
                    new Vector3(3, 0, 0),
                ],
                weights: [1, 1, 1, 1],
                knots: [0, 0, 0, 0, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            expect(pieces.length).toBe(1);
            for (const w of pieces[0].weights) {
                expect(w).toBeCloseTo(1, 10);
            }
        });
    });

    describe('Two-segment NURBS', () => {
        it('knots [0,0,0,0,0.5,1,1,1,1] decomposes to TWO rational Bezier pieces', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(5, 1, 0),
                    new Vector3(6, 0, 0),
                ],
                weights: [1, 1, 1, 1, 1],
                knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            expect(pieces.length).toBe(2);
        });

        it('two-piece decomposition matches reference NURBS evaluation at sampled parameters', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(5, 1, 0),
                    new Vector3(6, 0, 0),
                ],
                weights: [1, 1.5, 0.8, 2, 1],
                knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            const internalKnots = [0.5];
            const knotPoints = [nurbs.knots[3], ...internalKnots, nurbs.knots[nurbs.knots.length - 4]];

            // Sample several u values in each piece's parameter range.
            for (let i = 0; i < pieces.length; i++) {
                const uStart = knotPoints[i];
                const uEnd = knotPoints[i + 1];
                for (let s = 0; s <= 10; s++) {
                    const t = s / 10;
                    const u = uStart + t * (uEnd - uStart);
                    const nurbsPoint = evaluateNurbs(nurbs, u);
                    const bezierPoint = pointOnRationalBezier(pieces[i], t);
                    expect(bezierPoint.distanceTo(nurbsPoint)).toBeLessThan(1e-9);
                }
            }
        });

        it('endpoint continuity: piece i ends where piece i+1 begins', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(5, 1, 0),
                    new Vector3(6, 0, 0),
                ],
                weights: [1, 1, 1, 1, 1],
                knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            for (let i = 0; i < pieces.length - 1; i++) {
                expect(pieces[i].controls[3].distanceTo(pieces[i + 1].controls[0])).toBeLessThan(1e-10);
            }
        });
    });

    describe('Three-segment NURBS', () => {
        it('non-uniform internal knots [0.25, 0.75] produce three pieces matching reference evaluation', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(2, 3, 0),
                    new Vector3(4, 2, 0),
                    new Vector3(5, 1, 0),
                    new Vector3(6, 0, 0),
                ],
                weights: [1, 1, 1, 1, 1, 1],
                knots: [0, 0, 0, 0, 0.25, 0.75, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            expect(pieces.length).toBe(3);

            // Sampling equivalence.
            const knotPoints = [0, 0.25, 0.75, 1];
            for (let i = 0; i < pieces.length; i++) {
                const uStart = knotPoints[i];
                const uEnd = knotPoints[i + 1];
                for (let s = 0; s <= 8; s++) {
                    const t = s / 8;
                    const u = uStart + t * (uEnd - uStart);
                    const nurbsPoint = evaluateNurbs(nurbs, u);
                    const bezierPoint = pointOnRationalBezier(pieces[i], t);
                    expect(bezierPoint.distanceTo(nurbsPoint)).toBeLessThan(1e-9);
                }
            }
        });
    });

    describe('Rational sampling (weighted)', () => {
        it('preserves rational behavior: weights vary across pieces', () => {
            const nurbs: NurbsCurveCubic = {
                degree: 3,
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 2, 0),
                    new Vector3(3, 2, 0),
                    new Vector3(5, 2, 0),
                    new Vector3(6, 0, 0),
                ],
                weights: [1, 3, 0.5, 2, 1],
                knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            };
            const pieces = decomposeNurbsToRationalBeziers(nurbs);
            // At u=0.5, both reference NURBS and Bezier-piece-0 at t=1
            // (or Bezier-piece-1 at t=0) should match.
            const nurbsAtMid = evaluateNurbs(nurbs, 0.5);
            const piece0End = pointOnRationalBezier(pieces[0], 1);
            const piece1Start = pointOnRationalBezier(pieces[1], 0);
            expect(piece0End.distanceTo(nurbsAtMid)).toBeLessThan(1e-9);
            expect(piece1Start.distanceTo(nurbsAtMid)).toBeLessThan(1e-9);
        });
    });

    describe('Rejection paths', () => {
        const validControls = [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0),
            new Vector3(2, 1, 0),
            new Vector3(3, 0, 0),
        ];
        const validWeights = [1, 1, 1, 1];
        const validKnots = [0, 0, 0, 0, 1, 1, 1, 1];

        it('rejects degree !== 3', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 2 as 3,
                    controls: validControls,
                    weights: validWeights,
                    knots: validKnots,
                }),
            ).toThrowError(/degree must be 3/i);
        });

        it('rejects insufficient control points', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: [validControls[0], validControls[1], validControls[2]],
                    weights: [1, 1, 1],
                    knots: [0, 0, 0, 1, 1, 1],
                }),
            ).toThrowError(/at least 4 control/i);
        });

        it('rejects weights / controls mismatch', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: [1, 1, 1],
                    knots: validKnots,
                }),
            ).toThrowError(/weights array length/i);
        });

        it('rejects non-positive or non-finite weights', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: [1, 0, 1, 1],
                    knots: validKnots,
                }),
            ).toThrowError(/not a positive finite number/i);
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: [1, -1, 1, 1],
                    knots: validKnots,
                }),
            ).toThrowError(/not a positive finite number/i);
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: [1, NaN, 1, 1],
                    knots: validKnots,
                }),
            ).toThrowError(/not a positive finite number/i);
        });

        it('rejects wrong knot vector length', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: validWeights,
                    knots: [0, 0, 0, 0, 1, 1, 1], // 7, expected 8
                }),
            ).toThrowError(/knot vector length/i);
        });

        it('rejects non-monotone knot vector', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: validWeights,
                    knots: [0, 0, 0, 0.5, 0.4, 1, 1, 1], // out of order
                }),
            ).toThrowError(/non-decreasing/i);
        });

        it('rejects unclamped knot vector', () => {
            expect(() =>
                decomposeNurbsToRationalBeziers({
                    degree: 3,
                    controls: validControls,
                    weights: validWeights,
                    knots: [0, 0, 0, 0.1, 1, 1, 1, 1], // start clamp 0,0,0,0.1 instead of 0,0,0,0
                }),
            ).toThrowError(/not clamped/i);
        });
    });
});
