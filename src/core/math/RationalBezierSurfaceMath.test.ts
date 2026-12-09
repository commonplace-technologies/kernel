/**
 * ADR-009 F5a Phase 3d — rational bicubic Bezier surface math tests.
 *
 * Cover the core surface primitives:
 *
 *   1. **Corner cases.** S(0,0), S(1,0), S(0,1), S(1,1) return the
 *      four corner control points exactly.
 *   2. **Non-rational identity.** With all weights = 1, evaluation
 *      reduces to the standard non-rational bicubic Bezier formula
 *      (tensor product of Bernstein cubics).
 *   3. **Rational behavior.** With non-uniform weights, sampling
 *      matches the reference tensor-product rational Bezier formula.
 *   4. **Tessellation shape.** A density-N tessellation returns
 *      exactly `(N+1)²` points, with the (0,0), (N,0), (0,N), (N,N)
 *      corners matching the input control corners.
 *   5. **Tessellation rejects** non-finite, non-integer, non-positive
 *      density.
 *   6. **Patch shape validation** rejects malformed control / weight
 *      arrays.
 *
 * Reference formula used for sampling equivalence:
 *
 *     S(u, v) = (Σ_i Σ_j B_i(u) B_j(v) w_{i,j} P_{i,j})
 *             / (Σ_i Σ_j B_i(u) B_j(v) w_{i,j})
 *
 * where `B_k(t)` is the cubic Bernstein basis. The direct double-sum
 * is the textbook definition; `pointOnRationalBezierBicubic` should
 * match it within numerical tolerance for any (u, v).
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    pointOnRationalBezierBicubic,
    tessellateRationalBezierBicubic,
    type RationalBezierBicubicPatch,
} from './RationalBezierSurfaceMath';

/** Cubic Bernstein basis function `B_k(t)` for `k = 0..3`. */
function bernstein3(k: number, t: number): number {
    const s = 1 - t;
    switch (k) {
        case 0: return s * s * s;
        case 1: return 3 * s * s * t;
        case 2: return 3 * s * t * t;
        case 3: return t * t * t;
        default: throw new Error(`bernstein3: k must be 0..3 (got ${k})`);
    }
}

/**
 * Reference rational bicubic Bezier evaluation via direct
 * double-sum. O(16) per call — slower than de Casteljau but a
 * straightforward translation of the textbook formula, used as the
 * comparison target in sampling-equivalence tests.
 */
function referenceEvaluatePatch(
    patch: RationalBezierBicubicPatch,
    u: number,
    v: number,
): Vector3 {
    let numX = 0, numY = 0, numZ = 0, den = 0;
    for (let i = 0; i < 4; i++) {
        const Bu = bernstein3(i, u);
        for (let j = 0; j < 4; j++) {
            const Bv = bernstein3(j, v);
            const idx = i * 4 + j;
            const w = patch.weights[idx];
            const term = Bu * Bv * w;
            const P = patch.controls[idx];
            numX += term * P.x;
            numY += term * P.y;
            numZ += term * P.z;
            den += term;
        }
    }
    return new Vector3(numX / den, numY / den, numZ / den);
}

/** Helper to construct a 4×4 patch from a 4×4 array of (P, w) pairs. */
function makePatch(
    rows: [Vector3, number][][],
): RationalBezierBicubicPatch {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(rows[i][j][0]);
            weights.push(rows[i][j][1]);
        }
    }
    return { type: 'rational-bezier-bicubic', controls, weights };
}

describe('pointOnRationalBezierBicubic (ADR-009 F5a Phase 3d)', () => {
    describe('Corner cases', () => {
        // A simple "tilted Z" patch with distinct corner points.
        const patch: RationalBezierBicubicPatch = makePatch([
            [
                [new Vector3(0, 0, 0), 1],
                [new Vector3(0, 1, 0), 1],
                [new Vector3(0, 2, 0), 1],
                [new Vector3(0, 3, 0), 1],
            ],
            [
                [new Vector3(1, 0, 0.5), 1],
                [new Vector3(1, 1, 0.5), 1],
                [new Vector3(1, 2, 0.5), 1],
                [new Vector3(1, 3, 0.5), 1],
            ],
            [
                [new Vector3(2, 0, 1), 1],
                [new Vector3(2, 1, 1), 1],
                [new Vector3(2, 2, 1), 1],
                [new Vector3(2, 3, 1), 1],
            ],
            [
                [new Vector3(3, 0, 1.5), 1],
                [new Vector3(3, 1, 1.5), 1],
                [new Vector3(3, 2, 1.5), 1],
                [new Vector3(3, 3, 1.5), 1],
            ],
        ]);

        it('S(0, 0) = controls[0] (the (i=0, j=0) corner)', () => {
            const p = pointOnRationalBezierBicubic(patch, 0, 0);
            expect(p.distanceTo(patch.controls[0])).toBeLessThan(1e-12);
        });

        it('S(1, 0) = controls[12] (the (i=3, j=0) corner)', () => {
            const p = pointOnRationalBezierBicubic(patch, 1, 0);
            expect(p.distanceTo(patch.controls[12])).toBeLessThan(1e-12);
        });

        it('S(0, 1) = controls[3] (the (i=0, j=3) corner)', () => {
            const p = pointOnRationalBezierBicubic(patch, 0, 1);
            expect(p.distanceTo(patch.controls[3])).toBeLessThan(1e-12);
        });

        it('S(1, 1) = controls[15] (the (i=3, j=3) corner)', () => {
            const p = pointOnRationalBezierBicubic(patch, 1, 1);
            expect(p.distanceTo(patch.controls[15])).toBeLessThan(1e-12);
        });
    });

    describe('Non-rational identity (all weights = 1)', () => {
        // A bilinear patch in P space with curvature added through the
        // interior controls — checks that the tensor-product cubic
        // matches the reference formula.
        const patch: RationalBezierBicubicPatch = makePatch([
            [
                [new Vector3(0, 0, 0), 1],
                [new Vector3(0, 1, 0.2), 1],
                [new Vector3(0, 2, 0.2), 1],
                [new Vector3(0, 3, 0), 1],
            ],
            [
                [new Vector3(1, 0, 0.2), 1],
                [new Vector3(1, 1, 1), 1],
                [new Vector3(1, 2, 1), 1],
                [new Vector3(1, 3, 0.2), 1],
            ],
            [
                [new Vector3(2, 0, 0.2), 1],
                [new Vector3(2, 1, 1), 1],
                [new Vector3(2, 2, 1), 1],
                [new Vector3(2, 3, 0.2), 1],
            ],
            [
                [new Vector3(3, 0, 0), 1],
                [new Vector3(3, 1, 0.2), 1],
                [new Vector3(3, 2, 0.2), 1],
                [new Vector3(3, 3, 0), 1],
            ],
        ]);

        it('matches the reference Bernstein double-sum at S(0.5, 0.5)', () => {
            const got = pointOnRationalBezierBicubic(patch, 0.5, 0.5);
            const want = referenceEvaluatePatch(patch, 0.5, 0.5);
            expect(got.distanceTo(want)).toBeLessThan(1e-12);
        });

        it('matches the reference at a 5×5 sample grid', () => {
            for (let i = 0; i <= 4; i++) {
                for (let j = 0; j <= 4; j++) {
                    const u = i / 4;
                    const v = j / 4;
                    const got = pointOnRationalBezierBicubic(patch, u, v);
                    const want = referenceEvaluatePatch(patch, u, v);
                    expect(got.distanceTo(want)).toBeLessThan(1e-12);
                }
            }
        });
    });

    describe('Rational case (non-uniform weights)', () => {
        // Same control net, weights varied — verifies the homogeneous
        // de Casteljau path produces the same answer as the double-sum.
        const patch: RationalBezierBicubicPatch = makePatch([
            [
                [new Vector3(0, 0, 0), 1],
                [new Vector3(0, 1, 0.2), 2],
                [new Vector3(0, 2, 0.2), 0.5],
                [new Vector3(0, 3, 0), 1.5],
            ],
            [
                [new Vector3(1, 0, 0.2), 1.5],
                [new Vector3(1, 1, 1), 3],
                [new Vector3(1, 2, 1), 0.8],
                [new Vector3(1, 3, 0.2), 1.2],
            ],
            [
                [new Vector3(2, 0, 0.2), 0.7],
                [new Vector3(2, 1, 1), 2.5],
                [new Vector3(2, 2, 1), 1.1],
                [new Vector3(2, 3, 0.2), 0.9],
            ],
            [
                [new Vector3(3, 0, 0), 1],
                [new Vector3(3, 1, 0.2), 1.8],
                [new Vector3(3, 2, 0.2), 0.6],
                [new Vector3(3, 3, 0), 2],
            ],
        ]);

        it('matches the reference rational double-sum at a 5×5 grid', () => {
            for (let i = 0; i <= 4; i++) {
                for (let j = 0; j <= 4; j++) {
                    const u = i / 4;
                    const v = j / 4;
                    const got = pointOnRationalBezierBicubic(patch, u, v);
                    const want = referenceEvaluatePatch(patch, u, v);
                    expect(got.distanceTo(want)).toBeLessThan(1e-12);
                }
            }
        });

        it('corner evaluations still pick up the literal control points', () => {
            const s00 = pointOnRationalBezierBicubic(patch, 0, 0);
            const s10 = pointOnRationalBezierBicubic(patch, 1, 0);
            const s01 = pointOnRationalBezierBicubic(patch, 0, 1);
            const s11 = pointOnRationalBezierBicubic(patch, 1, 1);
            expect(s00.distanceTo(patch.controls[0])).toBeLessThan(1e-12);
            expect(s10.distanceTo(patch.controls[12])).toBeLessThan(1e-12);
            expect(s01.distanceTo(patch.controls[3])).toBeLessThan(1e-12);
            expect(s11.distanceTo(patch.controls[15])).toBeLessThan(1e-12);
        });
    });

    describe('Validation', () => {
        it('rejects controls array of the wrong length', () => {
            const patch = {
                type: 'rational-bezier-bicubic' as const,
                controls: [new Vector3(0, 0, 0)],
                weights: new Array(16).fill(1),
            };
            expect(() => pointOnRationalBezierBicubic(patch, 0, 0))
                .toThrowError(/controls array must have length 16/);
        });

        it('rejects weights array of the wrong length', () => {
            const patch = {
                type: 'rational-bezier-bicubic' as const,
                controls: new Array(16).fill(new Vector3(0, 0, 0)),
                weights: [1, 1, 1],
            };
            expect(() => pointOnRationalBezierBicubic(patch, 0, 0))
                .toThrowError(/weights array must have length 16/);
        });
    });
});

describe('tessellateRationalBezierBicubic (ADR-009 F5a Phase 3d)', () => {
    const patch: RationalBezierBicubicPatch = makePatch([
        [
            [new Vector3(0, 0, 0), 1],
            [new Vector3(0, 1, 0), 1],
            [new Vector3(0, 2, 0), 1],
            [new Vector3(0, 3, 0), 1],
        ],
        [
            [new Vector3(1, 0, 0.5), 1],
            [new Vector3(1, 1, 0.5), 1],
            [new Vector3(1, 2, 0.5), 1],
            [new Vector3(1, 3, 0.5), 1],
        ],
        [
            [new Vector3(2, 0, 1), 1],
            [new Vector3(2, 1, 1), 1],
            [new Vector3(2, 2, 1), 1],
            [new Vector3(2, 3, 1), 1],
        ],
        [
            [new Vector3(3, 0, 1.5), 1],
            [new Vector3(3, 1, 1.5), 1],
            [new Vector3(3, 2, 1.5), 1],
            [new Vector3(3, 3, 1.5), 1],
        ],
    ]);

    it('returns exactly (density + 1)² points', () => {
        for (const density of [1, 2, 4, 8]) {
            const samples = tessellateRationalBezierBicubic(patch, density);
            expect(samples.length).toBe((density + 1) * (density + 1));
        }
    });

    it('places corners at the four corner controls (density >= 1)', () => {
        for (const density of [1, 4, 8]) {
            const samples = tessellateRationalBezierBicubic(patch, density);
            const stride = density + 1;
            // (i=0, j=0) → controls[0]
            expect(samples[0 * stride + 0].distanceTo(patch.controls[0]))
                .toBeLessThan(1e-12);
            // (i=density, j=0) → controls[12]
            expect(samples[density * stride + 0].distanceTo(patch.controls[12]))
                .toBeLessThan(1e-12);
            // (i=0, j=density) → controls[3]
            expect(samples[0 * stride + density].distanceTo(patch.controls[3]))
                .toBeLessThan(1e-12);
            // (i=density, j=density) → controls[15]
            expect(samples[density * stride + density].distanceTo(patch.controls[15]))
                .toBeLessThan(1e-12);
        }
    });

    it('rejects non-finite density', () => {
        expect(() => tessellateRationalBezierBicubic(patch, NaN))
            .toThrowError(/positive integer/);
        expect(() => tessellateRationalBezierBicubic(patch, Infinity))
            .toThrowError(/positive integer/);
    });

    it('rejects non-integer density', () => {
        expect(() => tessellateRationalBezierBicubic(patch, 1.5))
            .toThrowError(/positive integer/);
    });

    it('rejects non-positive density', () => {
        expect(() => tessellateRationalBezierBicubic(patch, 0))
            .toThrowError(/positive integer/);
        expect(() => tessellateRationalBezierBicubic(patch, -3))
            .toThrowError(/positive integer/);
    });
});
