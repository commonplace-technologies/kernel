/**
 * ADR-009 F5a Phase 3d — NURBS surface decomposition tests.
 *
 * Verify `decomposeNurbsSurfaceToRationalBezierPatches` against a
 * reference Cox-de Boor 2D tensor-product evaluator. Layout mirrors
 * the curve-side test (`NurbsMath.test.ts`):
 *
 *   1. **Identity case**: a NURBS surface already in single-Bezier
 *      form (knotsU = knotsV = [0,0,0,0,1,1,1,1]) decomposes into one
 *      patch whose control net equals the input.
 *   2. **2×1 grid**: one internal u-knot, no internal v-knots →
 *      two patches in u, one strip in v. Count, sampling equivalence,
 *      and seam-continuity along the shared u-edge.
 *   3. **2×2 grid**: one internal u-knot and one internal v-knot →
 *      four patches. Sampling equivalence at a 5×5 grid.
 *   4. **Rational case**: non-trivial weights → decomposition still
 *      reproduces the surface to within 1e-9.
 *   5. **Rejection paths**: bad degrees, sizes, knot lengths, knot
 *      ordering, clamping, weight signs.
 *
 * The "sampling equivalence" path is the load-bearing correctness
 * check: each piece's local Bezier evaluation at `(t_u, t_v)` should
 * match the original NURBS evaluation at the corresponding global
 * `(u, v)` parameter.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    decomposeNurbsSurfaceToRationalBezierPatches,
    type NurbsSurfaceBicubic,
} from './NurbsSurfaceMath';
import {
    pointOnRationalBezierBicubic,
} from './RationalBezierSurfaceMath';

// ─── Reference Cox-de Boor 2D evaluator ─────────────────────────────

/**
 * Cox-de Boor B-spline basis values `N_{i, p}(u)` for `i = k-p..k`,
 * where `k` is the knot span containing `u`. Returns an array of
 * length `p + 1`. Pulled from the curve-side test's
 * `evaluateNurbs` and exposed as a reusable helper.
 */
function basisFunctions(
    p: number,
    u: number,
    U: readonly number[],
    k: number,
): number[] {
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
    return basis;
}

/**
 * Find the knot span `k` such that `U[k] ≤ u < U[k+1]`. Handles
 * boundary cases at the start and end of the parameter range.
 */
function findSpan(p: number, u: number, U: readonly number[], n: number): number {
    if (u >= U[n + 1]) return n;
    if (u <= U[p]) return p;
    for (let i = p; i <= n; i++) {
        if (U[i] <= u && u < U[i + 1]) return i;
    }
    throw new Error(`findSpan: span not found for u=${u}`);
}

/**
 * Reference NURBS surface evaluation via tensor-product Cox-de Boor.
 * Returns the surface point at parameters `(u, v)`. Used to validate
 * the decomposition by sample-by-sample comparison.
 */
function evaluateNurbsSurface(
    nurbs: NurbsSurfaceBicubic,
    u: number,
    v: number,
): Vector3 {
    const p = 3;
    const nU = nurbs.uCount - 1;
    const nV = nurbs.vCount - 1;
    const kU = findSpan(p, u, nurbs.knotsU, nU);
    const kV = findSpan(p, v, nurbs.knotsV, nV);
    const Nu = basisFunctions(p, u, nurbs.knotsU, kU);
    const Nv = basisFunctions(p, v, nurbs.knotsV, kV);
    let numX = 0, numY = 0, numZ = 0, den = 0;
    for (let i = 0; i <= p; i++) {
        const ii = kU - p + i;
        for (let j = 0; j <= p; j++) {
            const jj = kV - p + j;
            const idx = ii * nurbs.vCount + jj;
            const w = nurbs.weights[idx];
            const N = Nu[i] * Nv[j] * w;
            numX += N * nurbs.controls[idx].x;
            numY += N * nurbs.controls[idx].y;
            numZ += N * nurbs.controls[idx].z;
            den += N;
        }
    }
    return new Vector3(numX / den, numY / den, numZ / den);
}

// ─── Sampling-equivalence harness ───────────────────────────────────

/**
 * Locate the (u-piece, v-piece) and local Bezier parameters
 * `(t_u, t_v)` for a global `(u, v)` parameter.
 *
 * The piece grid is determined by the distinct internal knot values
 * in each direction; the first u-piece spans `[U[p], u_1]`, the
 * second spans `[u_1, u_2]`, etc.
 */
function pieceForParameter(
    u: number,
    distinctInternalKnots: readonly number[],
    paramStart: number,
    paramEnd: number,
): { piece: number; t: number } {
    const knotPoints = [paramStart, ...distinctInternalKnots, paramEnd];
    for (let i = 0; i < knotPoints.length - 1; i++) {
        const lo = knotPoints[i];
        const hi = knotPoints[i + 1];
        if (u >= lo && u <= hi) {
            const t = lo === hi ? 0 : (u - lo) / (hi - lo);
            return { piece: i, t };
        }
    }
    throw new Error(
        `pieceForParameter: u=${u} not in any piece range ` +
        `[${knotPoints.join(', ')}]`,
    );
}

/**
 * Collect distinct internal knot values from a clamped knot vector.
 * Mirror of the helper inside `NurbsSurfaceMath.ts`; duplicated here
 * to keep the test deps explicit.
 */
function distinctInternalKnots(
    knots: readonly number[],
    p: number,
    count: number,
): number[] {
    const distinct: number[] = [];
    for (let i = p + 1; i <= count; i++) {
        if (knots[i] !== knots[i - 1] && distinct[distinct.length - 1] !== knots[i]) {
            distinct.push(knots[i]);
        }
    }
    return distinct;
}

// ─── Fixture helpers ────────────────────────────────────────────────

/** Construct a `NurbsSurfaceBicubic` from a 2D array of (P, w) pairs. */
function makeSurface(
    rows: [Vector3, number][][],
    knotsU: number[],
    knotsV: number[],
): NurbsSurfaceBicubic {
    const countU = rows.length;
    const countV = rows[0].length;
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < countU; i++) {
        for (let j = 0; j < countV; j++) {
            controls.push(rows[i][j][0]);
            weights.push(rows[i][j][1]);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        uCount: countU,
        vCount: countV,
        knotsU,
        knotsV,
    };
}

// ─── Tests ──────────────────────────────────────────────────────────

describe('decomposeNurbsSurfaceToRationalBezierPatches (ADR-009 F5a Phase 3d)', () => {
    describe('Identity case (single Bezier patch)', () => {
        it('decomposes to ONE patch with the input control net', () => {
            // knotsU = knotsV = [0,0,0,0,1,1,1,1] → single Bezier in
            // each direction → single bicubic Bezier patch.
            const nurbs = makeSurface(
                [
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
                ],
                [0, 0, 0, 0, 1, 1, 1, 1],
                [0, 0, 0, 0, 1, 1, 1, 1],
            );
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            expect(pieces.length).toBe(1);
            expect(pieces[0].length).toBe(1);
            const patch = pieces[0][0];
            for (let i = 0; i < 16; i++) {
                expect(patch.controls[i].distanceTo(nurbs.controls[i])).toBeLessThan(1e-10);
                expect(patch.weights[i]).toBeCloseTo(nurbs.weights[i], 10);
            }
        });

        it('non-rational identity (all weights = 1) preserves unit weights', () => {
            const nurbs = makeSurface(
                [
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
                ],
                [0, 0, 0, 0, 1, 1, 1, 1],
                [0, 0, 0, 0, 1, 1, 1, 1],
            );
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            expect(pieces.length).toBe(1);
            expect(pieces[0].length).toBe(1);
            for (const w of pieces[0][0].weights) {
                expect(w).toBeCloseTo(1, 10);
            }
        });
    });

    describe('2×1 grid (one internal u-knot, no internal v-knots)', () => {
        // Surface: 5 controls in u (one internal u-knot at 0.5),
        // 4 controls in v (single Bezier in v).
        const nurbs = makeSurface(
            [
                [
                    [new Vector3(0, 0, 0), 1],
                    [new Vector3(0, 1, 0), 1],
                    [new Vector3(0, 2, 0), 1],
                    [new Vector3(0, 3, 0), 1],
                ],
                [
                    [new Vector3(1, 0, 0.5), 1],
                    [new Vector3(1, 1, 1), 1],
                    [new Vector3(1, 2, 1), 1],
                    [new Vector3(1, 3, 0.5), 1],
                ],
                [
                    [new Vector3(2, 0, 0.7), 1],
                    [new Vector3(2, 1, 1.2), 1],
                    [new Vector3(2, 2, 1.2), 1],
                    [new Vector3(2, 3, 0.7), 1],
                ],
                [
                    [new Vector3(3, 0, 0.5), 1],
                    [new Vector3(3, 1, 1), 1],
                    [new Vector3(3, 2, 1), 1],
                    [new Vector3(3, 3, 0.5), 1],
                ],
                [
                    [new Vector3(4, 0, 0), 1],
                    [new Vector3(4, 1, 0), 1],
                    [new Vector3(4, 2, 0), 1],
                    [new Vector3(4, 3, 0), 1],
                ],
            ],
            [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            [0, 0, 0, 0, 1, 1, 1, 1],
        );

        it('returns exactly 2 u-strips with 1 patch each', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            expect(pieces.length).toBe(2);
            expect(pieces[0].length).toBe(1);
            expect(pieces[1].length).toBe(1);
        });

        it('sample equivalence with the NURBS reference on a 5×5 (u, v) grid', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            const distinctU = distinctInternalKnots(nurbs.knotsU, 3, nurbs.uCount);
            const distinctV = distinctInternalKnots(nurbs.knotsV, 3, nurbs.vCount);
            for (let i = 0; i <= 4; i++) {
                for (let j = 0; j <= 4; j++) {
                    const u = i / 4;
                    const v = j / 4;
                    const { piece: pi, t: tu } = pieceForParameter(u, distinctU, 0, 1);
                    const { piece: pj, t: tv } = pieceForParameter(v, distinctV, 0, 1);
                    const got = pointOnRationalBezierBicubic(pieces[pi][pj], tu, tv);
                    const want = evaluateNurbsSurface(nurbs, u, v);
                    expect(got.distanceTo(want)).toBeLessThan(1e-9);
                }
            }
        });

        it('seam continuity: patches share the seam edge in space', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            const left = pieces[0][0];
            const right = pieces[1][0];
            // The seam is at the u = 0.5 knot: left.controls[i=3, j=*]
            // should match right.controls[i=0, j=*] for j = 0..3.
            for (let j = 0; j < 4; j++) {
                const leftEdge = left.controls[3 * 4 + j];   // i=3 row of left
                const rightEdge = right.controls[0 * 4 + j]; // i=0 row of right
                expect(leftEdge.distanceTo(rightEdge)).toBeLessThan(1e-10);
            }
        });
    });

    describe('2×2 grid (one internal u-knot and one internal v-knot)', () => {
        // 5×5 control net with knotsU = [0,0,0,0,0.5,1,1,1,1] and
        // knotsV = [0,0,0,0,0.5,1,1,1,1].
        const nurbs = makeSurface(
            [
                [
                    [new Vector3(0, 0, 0), 1],
                    [new Vector3(0, 1, 0), 1],
                    [new Vector3(0, 2, 0), 1],
                    [new Vector3(0, 3, 0), 1],
                    [new Vector3(0, 4, 0), 1],
                ],
                [
                    [new Vector3(1, 0, 0.3), 1],
                    [new Vector3(1, 1, 0.5), 1],
                    [new Vector3(1, 2, 0.6), 1],
                    [new Vector3(1, 3, 0.5), 1],
                    [new Vector3(1, 4, 0.3), 1],
                ],
                [
                    [new Vector3(2, 0, 0.4), 1],
                    [new Vector3(2, 1, 0.8), 1],
                    [new Vector3(2, 2, 1), 1],
                    [new Vector3(2, 3, 0.8), 1],
                    [new Vector3(2, 4, 0.4), 1],
                ],
                [
                    [new Vector3(3, 0, 0.3), 1],
                    [new Vector3(3, 1, 0.5), 1],
                    [new Vector3(3, 2, 0.6), 1],
                    [new Vector3(3, 3, 0.5), 1],
                    [new Vector3(3, 4, 0.3), 1],
                ],
                [
                    [new Vector3(4, 0, 0), 1],
                    [new Vector3(4, 1, 0), 1],
                    [new Vector3(4, 2, 0), 1],
                    [new Vector3(4, 3, 0), 1],
                    [new Vector3(4, 4, 0), 1],
                ],
            ],
            [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
        );

        it('returns a 2×2 grid of patches', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            expect(pieces.length).toBe(2);
            expect(pieces[0].length).toBe(2);
            expect(pieces[1].length).toBe(2);
        });

        it('sample equivalence on a 5×5 (u, v) grid', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            const distinctU = distinctInternalKnots(nurbs.knotsU, 3, nurbs.uCount);
            const distinctV = distinctInternalKnots(nurbs.knotsV, 3, nurbs.vCount);
            for (let i = 0; i <= 4; i++) {
                for (let j = 0; j <= 4; j++) {
                    const u = i / 4;
                    const v = j / 4;
                    const { piece: pi, t: tu } = pieceForParameter(u, distinctU, 0, 1);
                    const { piece: pj, t: tv } = pieceForParameter(v, distinctV, 0, 1);
                    const got = pointOnRationalBezierBicubic(pieces[pi][pj], tu, tv);
                    const want = evaluateNurbsSurface(nurbs, u, v);
                    expect(got.distanceTo(want)).toBeLessThan(1e-9);
                }
            }
        });

        it('seam continuity in u and v', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            // u-seam between pieces[0][j] and pieces[1][j].
            for (let j = 0; j < 2; j++) {
                for (let cv = 0; cv < 4; cv++) {
                    const lo = pieces[0][j].controls[3 * 4 + cv]; // i=3 row of upper-u strip
                    const hi = pieces[1][j].controls[0 * 4 + cv]; // i=0 row of next strip
                    expect(lo.distanceTo(hi)).toBeLessThan(1e-10);
                }
            }
            // v-seam between pieces[i][0] and pieces[i][1].
            for (let i = 0; i < 2; i++) {
                for (let cu = 0; cu < 4; cu++) {
                    const lo = pieces[i][0].controls[cu * 4 + 3]; // j=3 column of left-v patch
                    const hi = pieces[i][1].controls[cu * 4 + 0]; // j=0 column of next patch
                    expect(lo.distanceTo(hi)).toBeLessThan(1e-10);
                }
            }
        });
    });

    describe('3×1 grid (two internal u-knots, non-uniform spacing)', () => {
        // 6 controls in u, knotsU = [0,0,0,0,0.25,0.75,1,1,1,1].
        // 4 controls in v (single Bezier in v).
        const nurbs = makeSurface(
            [
                [
                    [new Vector3(0, 0, 0), 1],
                    [new Vector3(0, 1, 0), 1],
                    [new Vector3(0, 2, 0), 1],
                    [new Vector3(0, 3, 0), 1],
                ],
                [
                    [new Vector3(1, 0, 0.3), 1],
                    [new Vector3(1, 1, 0.5), 1],
                    [new Vector3(1, 2, 0.5), 1],
                    [new Vector3(1, 3, 0.3), 1],
                ],
                [
                    [new Vector3(2, 0, 0.6), 1],
                    [new Vector3(2, 1, 1), 1],
                    [new Vector3(2, 2, 1), 1],
                    [new Vector3(2, 3, 0.6), 1],
                ],
                [
                    [new Vector3(3, 0, 0.6), 1],
                    [new Vector3(3, 1, 1), 1],
                    [new Vector3(3, 2, 1), 1],
                    [new Vector3(3, 3, 0.6), 1],
                ],
                [
                    [new Vector3(4, 0, 0.3), 1],
                    [new Vector3(4, 1, 0.5), 1],
                    [new Vector3(4, 2, 0.5), 1],
                    [new Vector3(4, 3, 0.3), 1],
                ],
                [
                    [new Vector3(5, 0, 0), 1],
                    [new Vector3(5, 1, 0), 1],
                    [new Vector3(5, 2, 0), 1],
                    [new Vector3(5, 3, 0), 1],
                ],
            ],
            [0, 0, 0, 0, 0.25, 0.75, 1, 1, 1, 1],
            [0, 0, 0, 0, 1, 1, 1, 1],
        );

        it('returns 3 u-strips with 1 patch each', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            expect(pieces.length).toBe(3);
            for (const strip of pieces) expect(strip.length).toBe(1);
        });

        it('sample equivalence on a 5×5 grid (non-uniform u spacing)', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            const distinctU = distinctInternalKnots(nurbs.knotsU, 3, nurbs.uCount);
            const distinctV = distinctInternalKnots(nurbs.knotsV, 3, nurbs.vCount);
            for (let i = 0; i <= 4; i++) {
                for (let j = 0; j <= 4; j++) {
                    const u = i / 4;
                    const v = j / 4;
                    const { piece: pi, t: tu } = pieceForParameter(u, distinctU, 0, 1);
                    const { piece: pj, t: tv } = pieceForParameter(v, distinctV, 0, 1);
                    const got = pointOnRationalBezierBicubic(pieces[pi][pj], tu, tv);
                    const want = evaluateNurbsSurface(nurbs, u, v);
                    expect(got.distanceTo(want)).toBeLessThan(1e-9);
                }
            }
        });

        it('seam continuity across both u-seams', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            for (let s = 0; s < 2; s++) {
                for (let j = 0; j < 4; j++) {
                    const lo = pieces[s][0].controls[3 * 4 + j];
                    const hi = pieces[s + 1][0].controls[0 * 4 + j];
                    expect(lo.distanceTo(hi)).toBeLessThan(1e-10);
                }
            }
        });
    });

    describe('Rational case (non-uniform weights, 2×1 grid)', () => {
        const nurbs = makeSurface(
            [
                [
                    [new Vector3(0, 0, 0), 1],
                    [new Vector3(0, 1, 0), 1.4],
                    [new Vector3(0, 2, 0), 0.6],
                    [new Vector3(0, 3, 0), 1.2],
                ],
                [
                    [new Vector3(1, 0, 0.5), 0.9],
                    [new Vector3(1, 1, 1), 2],
                    [new Vector3(1, 2, 1), 0.5],
                    [new Vector3(1, 3, 0.5), 1.3],
                ],
                [
                    [new Vector3(2, 0, 0.7), 1.1],
                    [new Vector3(2, 1, 1.2), 1.7],
                    [new Vector3(2, 2, 1.2), 0.4],
                    [new Vector3(2, 3, 0.7), 1.5],
                ],
                [
                    [new Vector3(3, 0, 0.5), 0.8],
                    [new Vector3(3, 1, 1), 2.2],
                    [new Vector3(3, 2, 1), 0.7],
                    [new Vector3(3, 3, 0.5), 1.1],
                ],
                [
                    [new Vector3(4, 0, 0), 1],
                    [new Vector3(4, 1, 0), 1.3],
                    [new Vector3(4, 2, 0), 0.5],
                    [new Vector3(4, 3, 0), 1.4],
                ],
            ],
            [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
            [0, 0, 0, 0, 1, 1, 1, 1],
        );

        it('sample equivalence on a 5×5 (u, v) grid', () => {
            const pieces = decomposeNurbsSurfaceToRationalBezierPatches(nurbs);
            const distinctU = distinctInternalKnots(nurbs.knotsU, 3, nurbs.uCount);
            const distinctV = distinctInternalKnots(nurbs.knotsV, 3, nurbs.vCount);
            for (let i = 0; i <= 4; i++) {
                for (let j = 0; j <= 4; j++) {
                    const u = i / 4;
                    const v = j / 4;
                    const { piece: pi, t: tu } = pieceForParameter(u, distinctU, 0, 1);
                    const { piece: pj, t: tv } = pieceForParameter(v, distinctV, 0, 1);
                    const got = pointOnRationalBezierBicubic(pieces[pi][pj], tu, tv);
                    const want = evaluateNurbsSurface(nurbs, u, v);
                    expect(got.distanceTo(want)).toBeLessThan(1e-9);
                }
            }
        });
    });

    describe('Rejection paths', () => {
        const okControls = () => {
            const arr: Vector3[] = [];
            for (let i = 0; i < 16; i++) arr.push(new Vector3(i, 0, 0));
            return arr;
        };
        const okWeights = () => new Array(16).fill(1);
        const okKnots = () => [0, 0, 0, 0, 1, 1, 1, 1];

        it('rejects degreeU !== 3', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 2 as 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/degreeU must be 3/i);
        });

        it('rejects degreeV !== 3', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 2 as 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/degreeV must be 3/i);
        });

        it('rejects insufficient u controls', () => {
            // countU = 3, countV = 4 → 12 controls, but countU < 4.
            const controls: Vector3[] = [];
            for (let i = 0; i < 12; i++) controls.push(new Vector3(i, 0, 0));
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls,
                    weights: new Array(12).fill(1),
                    uCount: 3,
                    vCount: 4,
                    knotsU: [0, 0, 0, 1, 1, 1, 1],
                    knotsV: okKnots(),
                }),
            ).toThrowError(/uCount must be at least 4/);
        });

        it('rejects insufficient v controls', () => {
            const controls: Vector3[] = [];
            for (let i = 0; i < 12; i++) controls.push(new Vector3(i, 0, 0));
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls,
                    weights: new Array(12).fill(1),
                    uCount: 4,
                    vCount: 3,
                    knotsU: okKnots(),
                    knotsV: [0, 0, 0, 1, 1, 1, 1],
                }),
            ).toThrowError(/vCount must be at least 4/);
        });

        it('rejects mismatched controls length', () => {
            // uCount * vCount = 16, but only 10 supplied.
            const controls: Vector3[] = [];
            for (let i = 0; i < 10; i++) controls.push(new Vector3(i, 0, 0));
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls,
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/controls length .* must equal uCount \* vCount/);
        });

        it('rejects mismatched weights length', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: [1, 1, 1, 1],
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/weights length .* must equal uCount \* vCount/);
        });

        it('rejects non-positive weights', () => {
            const w = new Array(16).fill(1);
            w[5] = 0;
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: w,
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/not a positive finite number/);
        });

        it('rejects negative weights', () => {
            const w = new Array(16).fill(1);
            w[8] = -2;
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: w,
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/not a positive finite number/);
        });

        it('rejects NaN weights', () => {
            const w = new Array(16).fill(1);
            w[3] = NaN;
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: w,
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: okKnots(),
                }),
            ).toThrowError(/not a positive finite number/);
        });

        it('rejects wrong knotsU length', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: [0, 0, 0, 0, 1, 1, 1], // 7, expected 8
                    knotsV: okKnots(),
                }),
            ).toThrowError(/knotsU length must be/);
        });

        it('rejects wrong knotsV length', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: [0, 0, 0, 0, 1, 1, 1, 1, 1], // 9, expected 8
                }),
            ).toThrowError(/knotsV length must be/);
        });

        it('rejects non-monotone knotsU', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: [0, 0, 0, 0.5, 0.3, 1, 1, 1],
                    knotsV: okKnots(),
                }),
            ).toThrowError(/non-decreasing/);
        });

        it('rejects unclamped knotsU at the start', () => {
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: [0, 0, 0, 0.1, 1, 1, 1, 1],
                    knotsV: okKnots(),
                }),
            ).toThrowError(/not clamped/);
        });

        it('rejects unclamped knotsV at the start (monotone but not clamped)', () => {
            // First p+1 entries should all equal. Here 0,0,0,0.1 — monotone
            // but not clamped, so the validator should reject specifically on
            // the clamp rule.
            expect(() =>
                decomposeNurbsSurfaceToRationalBezierPatches({
                    degreeU: 3,
                    degreeV: 3,
                    controls: okControls(),
                    weights: okWeights(),
                    uCount: 4,
                    vCount: 4,
                    knotsU: okKnots(),
                    knotsV: [0, 0, 0, 0.1, 1, 1, 1, 1],
                }),
            ).toThrowError(/not clamped/);
        });
    });
});
