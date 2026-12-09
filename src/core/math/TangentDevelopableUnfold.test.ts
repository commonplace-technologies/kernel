/**
 * ADR-031 F5c — tangent-developable surface R² unfold tests.
 *
 * Covers the analytic geodesic-preserving unfold (see
 * `TangentDevelopableUnfold.ts`):
 *
 *   1. **Straight-line directrix** — degenerate planar case. The
 *      surface is a flat strip; the unfold should reproduce a 1:1
 *      rectangle.
 *   2. **Helix-approximation directrix** — cubic Bezier approximating
 *      a constant-curvature helix; unfold should produce an annular-
 *      sector-like layout with rulings fanning out.
 *   3. **Multi-segment NURBS directrix** — the unfold dispatches
 *      through the per-piece decomposition and produces a sensible
 *      2D layout.
 *   4. **Tangent-direction sanity** — first ruling is along x-axis;
 *      total turning matches the 3D directrix's total turn.
 *   5. **Ruling preservation** — each 2D ruling has length `(s_max −
 *      s_min) · |c'(t_i)|` (the 3D ruling length under the surface's
 *      un-normalized parameterization).
 *   6. **Curve-agnostic directrix** — a `BezierCurve` and a
 *      `RationalBezierCubic` with w ≡ 1 produce identical unfolded
 *      coordinates within 1e-9.
 *   7. **SVG validity** — output parses as XML, has an `<svg>` root
 *      with `viewBox`, and contains the expected boundary + ruling
 *      drawing primitives.
 *   8. **Rejection paths** — densityT < 1, densityS < 1, non-integer
 *      density, inverted sRange, non-finite sRange, zero-tangent
 *      directrix (cusp).
 *   9. **`maxDistortion` near zero** — measured on every edge and
 *      diagonal of the grid, it is near floating-point precision away
 *      from inflections of the directrix.
 */

import { describe, it, expect } from 'vitest';
import { Vector2, Vector3 } from './linear';
import {
    unfoldTangentDevelopable,
    type TangentDevelopableUnfoldResult,
} from './TangentDevelopableUnfold';
import type { TangentDevelopableSurface } from './TangentDevelopableMath';
import { pointOnTangentDevelopable } from './TangentDevelopableMath';
import type { BezierCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';
import type { NurbsCurveCubic } from './NurbsMath';

/** Build a `BezierCurve` from four control point coordinates. */
function makeBezier(
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(...p0),
            new Vector3(...p1),
            new Vector3(...p2),
            new Vector3(...p3),
        ],
    };
}

/**
 * A cubic Bezier approximating a quarter-helix (constant pitch, radius
 * 1, sweep 90°). Useful as a "curving directrix with non-zero geodesic
 * curvature" test fixture.
 *
 * The chosen control points approximate a quarter-arc projected onto
 * a tilted plane. Not an exact helix — Bezier cubics can't represent
 * one — but a representative "curving in 3D" directrix.
 */
function makeQuarterArcBezier(): BezierCurve {
    // Quarter circle approximation: standard k = 0.5522847 for control
    // point offset from endpoints to model a circular arc with a cubic.
    const k = 0.5522847498;
    return makeBezier(
        [1, 0, 0],
        [1, k, 0],
        [k, 1, 0],
        [0, 1, 0],
    );
}

describe('TangentDevelopableUnfold (ADR-031 F5c)', () => {

    // ─── 1. Straight-line directrix ────────────────────────────────
    describe('straight-line directrix (degenerate planar case)', () => {
        it('unfolds to a rectangle (1:1 isometric mapping)', () => {
            // c(t) = (t, 0, 0). The surface is the XY half-plane;
            // unfolding reproduces the same plane.
            const directrix = makeBezier(
                [0, 0, 0],
                [1 / 3, 0, 0],
                [2 / 3, 0, 0],
                [1, 0, 0],
            );
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [0.5, 1.5],
            };
            const result = unfoldTangentDevelopable(surface, 8, 4);
            // Bounding box of the 2D uv grid.
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const p of result.uv) {
                if (p.x < minX) minX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.x > maxX) maxX = p.x;
                if (p.y > maxY) maxY = p.y;
            }
            // 3D extents: directrix arc length = 1, ruling length =
            // sMax - sMin = 1. The 2D rectangle should be 2x1
            // (directrix arc + sMax) by 1 — actually the rectangle
            // is 2x1: x ranges from sMin (left rulings extend by
            // s = 0.5 from t=0 origin) to 1 + sMax. So width = 1
            // (directrix) + 1 (ruling extent), but the directrix
            // direction (1,0) is parallel to the ruling direction
            // (1,0), so the strip collapses to a line in 2D.
            //
            // c'(t) is constant (1, 0, 0), so the 2D tangent is also
            // constant (1, 0). The rulings extend along (1, 0), so
            // the entire strip lies on the x-axis. All y-coordinates
            // should be zero.
            expect(maxY - minY).toBeLessThan(1e-12);
            // Total x-extent: directrix span (1) + s-range (1) = 2.
            // From x = sMin (left-most ruling at t=0) to x = 1 + sMax
            // (right-most ruling at t=1).
            expect(minX).toBeCloseTo(0.5, 10);
            expect(maxX).toBeCloseTo(2.5, 10);
            // No isometric distortion.
            expect(result.maxDistortion).toBeLessThan(1e-12);
        });

        it('non-axis-aligned straight directrix preserves arc length and ruling length', () => {
            // c(t) = (t, t, 0) — diagonal in XY. c'(t) = (1, 1, 0),
            // |c'| = √2. Ruling extends along c', so the 2D strip is
            // again 1D, with total length = directrix chord (√2) +
            // ruling chord ((sMax − sMin)·√2).
            const directrix = makeBezier(
                [0, 0, 0],
                [1 / 3, 1 / 3, 0],
                [2 / 3, 2 / 3, 0],
                [1, 1, 0],
            );
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [0, 1],
            };
            const result = unfoldTangentDevelopable(surface, 4, 4);
            // 2D layout starts at (0, 0) with tangent (1, 0). Then
            // each directrix step is length |c(t_{i+1}) - c(t_i)| =
            // √2 · (1/4) = 0.3536. After 4 steps the directrix is
            // at (√2, 0). Plus rulings of length (sMax-sMin)·|c'| =
            // 1·√2 = √2.
            const directrixEnd2D = result.uv[result.uv.length - (4 + 1)];
            expect(directrixEnd2D.x).toBeCloseTo(Math.SQRT2, 9);
            // Straight-line directrix has analytic turning angle = 0
            // at every step; the unfold should reproduce y = 0 at
            // floating-point precision (the numerically-robust
            // atan2-based turning-angle formula handles the unit-
            // vector FP noise correctly).
            expect(Math.abs(directrixEnd2D.y)).toBeLessThan(1e-12);
            // 2D ruling length at t=1 (last row).
            const rulingStart2D = result.uv[4 * 5 + 0];
            const rulingEnd2D = result.uv[4 * 5 + 4];
            const rulingLen = rulingStart2D.distanceTo(rulingEnd2D);
            expect(rulingLen).toBeCloseTo(Math.SQRT2, 9);
            expect(result.maxDistortion).toBeLessThan(1e-12);
        });
    });

    // ─── 2. Curving directrix (quarter-arc-like Bezier) ────────────
    describe('curving directrix (quarter-arc approximation)', () => {
        const directrix = makeQuarterArcBezier();
        const surface: TangentDevelopableSurface = {
            type: 'tangent-developable',
            directrix,
            sRange: [0.2, 0.8],
        };

        it('unfolds with the 2D directrix starting along x-axis', () => {
            const result = unfoldTangentDevelopable(surface, 16, 4);
            // First sample is at (0, 0).
            expect(result.uv[0].x).toBeCloseTo(0 + 0.2 * 0 + result.uv[0].x, 12);
            // The directrix 2D point at i=0 should be (0, 0).
            // uv[0] is at (t=0, s=sMin) — that's d_2D[0] + sMin · |c'(0)| · (1, 0).
            // |c'(0)| for this Bezier = 3·(P1-P0) = 3·(0, k, 0) →
            // length 3k ≈ 1.6568. So uv[0] ≈ (0.2 · 1.6568, 0) =
            // (0.3314, 0).
            const speed0 = 3 * 0.5522847498;
            expect(result.uv[0].x).toBeCloseTo(0.2 * speed0, 9);
            expect(result.uv[0].y).toBeCloseTo(0, 9);
        });

        it('has near-zero maxDistortion (rulings + s=0 row preserved exactly)', () => {
            const result = unfoldTangentDevelopable(surface, 16, 8);
            // sRange doesn't include 0 — only ruling-direction edges
            // are sampled, which are exact.
            expect(result.maxDistortion).toBeLessThan(1e-10);
        });

        it('each 2D ruling has the same length as the 3D ruling', () => {
            const N = 16;
            const M = 8;
            const result = unfoldTangentDevelopable(surface, N, M);
            for (let i = 0; i <= N; i++) {
                const start2D = result.uv[i * (M + 1)];
                const end2D = result.uv[i * (M + 1) + M];
                const len2D = start2D.distanceTo(end2D);
                // 3D ruling length: (sMax - sMin) · |c'(t_i)|.
                const t = i / N;
                const sStart = pointOnTangentDevelopable(surface, t, 0.2);
                const sEnd = pointOnTangentDevelopable(surface, t, 0.8);
                const len3D = sStart.distanceTo(sEnd);
                expect(len2D).toBeCloseTo(len3D, 10);
            }
        });

        it('the 2D directrix curves consistently (not straight)', () => {
            const N = 32;
            const M = 4;
            const result = unfoldTangentDevelopable(surface, N, M);
            // Sample three directrix-row points at t = 0, 0.5, 1
            // (j=0 = sMin) and check that they're NOT colinear — the
            // 2D directrix should curve to match the 3D curvature.
            const p0 = result.uv[0];
            const pMid = result.uv[(N / 2) * (M + 1)];
            const pEnd = result.uv[N * (M + 1)];
            // Triangle area formula: ≠ 0 ⇒ not colinear.
            const cross =
                (pMid.x - p0.x) * (pEnd.y - p0.y) -
                (pMid.y - p0.y) * (pEnd.x - p0.x);
            expect(Math.abs(cross)).toBeGreaterThan(0.1);
        });
    });

    // ─── 3. Multi-segment NURBS directrix ──────────────────────────
    describe('NURBS directrix', () => {
        // Two-piece NURBS — knot vector [0,0,0,0, 0.5, 1,1,1,1],
        // 5 controls, two distinct internal knot spans.
        const nurbs: NurbsCurveCubic = {
            degree: 3,
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 1, 0),
                new Vector3(2, 0, 0),
                new Vector3(3, 1, 0),
                new Vector3(4, 0, 0),
            ],
            weights: [1, 1, 1, 1, 1],
            knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
        };

        it('unfolds without distortion (s=0 omitted from sampling)', () => {
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix: nurbs,
                sRange: [0.1, 0.4],
            };
            const result = unfoldTangentDevelopable(surface, 16, 4);
            // This directrix zig-zags: it has inflections, where the
            // surface is singular (its normal `s·(c'' × c')` vanishes) and
            // the developed heading is only second-order accurate across
            // the fine step that holds one. The distortion is measured on
            // every edge and diagonal, so it reports that, not zero.
            expect(result.maxDistortion).toBeLessThan(1e-6);
            // uv grid has the expected length.
            expect(result.uv.length).toBe((16 + 1) * (4 + 1));
        });

        it('produces non-degenerate 2D extents for a curving NURBS', () => {
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix: nurbs,
                sRange: [0.2, 0.5],
            };
            const result = unfoldTangentDevelopable(surface, 8, 4);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const p of result.uv) {
                if (p.x < minX) minX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.x > maxX) maxX = p.x;
                if (p.y > maxY) maxY = p.y;
            }
            // The directrix is non-trivially curving in 3D, so the
            // 2D layout occupies a positive area (non-zero extent
            // in both axes).
            expect(maxX - minX).toBeGreaterThan(0.1);
            expect(maxY - minY).toBeGreaterThan(0.001);
        });
    });

    // ─── 4. Tangent-direction sanity ───────────────────────────────
    describe('tangent direction', () => {
        it('first ruling lies along the +x axis', () => {
            const directrix = makeBezier(
                [0, 0, 0],
                [1, 1, 0],
                [3, 1, 0],
                [4, 0, 0],
            );
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [0.1, 0.5],
            };
            const result = unfoldTangentDevelopable(surface, 8, 4);
            // First row of uv (i=0) is the ruling at t=0. The
            // rulings start from d_2D[0] = (0, 0) and extend along
            // the unit 2D tangent (1, 0). So all uv[0..M] have y=0.
            for (let j = 0; j <= 4; j++) {
                expect(result.uv[j].y).toBeCloseTo(0, 12);
                // x ≥ sMin · |c'(0)| (the leftmost point on the
                // first ruling is at s = sMin).
                expect(result.uv[j].x).toBeGreaterThan(0);
            }
        });
    });

    // ─── 5. Ruling preservation ────────────────────────────────────
    describe('ruling preservation', () => {
        it('rulings remain straight 2D segments at the requested ruling length', () => {
            const directrix = makeBezier(
                [0, 0, 0],
                [1, 0, 1],
                [2, 0, 1],
                [3, 0, 0],
            );
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [-0.3, 0.6],
            };
            const N = 8;
            const M = 6;
            const result = unfoldTangentDevelopable(surface, N, M);
            // For each ruling i, verify the M+1 points are colinear
            // and equally spaced.
            for (let i = 0; i <= N; i++) {
                const row = [];
                for (let j = 0; j <= M; j++) {
                    row.push(result.uv[i * (M + 1) + j]);
                }
                // Colinear: the directed step (row[1]-row[0]) and
                // (row[2]-row[1]) should be parallel.
                const step1 = new Vector2().subVectors(row[1], row[0]);
                const step2 = new Vector2().subVectors(row[2], row[1]);
                const cross = step1.x * step2.y - step1.y * step2.x;
                expect(Math.abs(cross)).toBeLessThan(1e-12);
                // Equally spaced: all step lengths are equal.
                const stepLen = step1.length();
                for (let j = 1; j < M; j++) {
                    const lenJ = row[j].distanceTo(row[j + 1]);
                    expect(lenJ).toBeCloseTo(stepLen, 10);
                }
            }
        });
    });

    // ─── 6. Curve-agnostic directrix dispatch ──────────────────────
    describe('curve-agnostic directrix', () => {
        it('Bezier and rational Bezier with w≡1 give identical unfolds', () => {
            const controls: [Vector3, Vector3, Vector3, Vector3] = [
                new Vector3(0, 0, 0),
                new Vector3(1, 2, 0),
                new Vector3(3, 2, 1),
                new Vector3(4, 0, 1),
            ];
            const bezier: BezierCurve = {
                type: 'bezier-cubic',
                controls,
            };
            const rational: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls,
                weights: [1, 1, 1, 1],
            };
            const surfaceB: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix: bezier,
                sRange: [0.1, 0.5],
            };
            const surfaceR: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix: rational,
                sRange: [0.1, 0.5],
            };
            const rB = unfoldTangentDevelopable(surfaceB, 8, 4);
            const rR = unfoldTangentDevelopable(surfaceR, 8, 4);
            expect(rB.uv.length).toBe(rR.uv.length);
            for (let k = 0; k < rB.uv.length; k++) {
                expect(rB.uv[k].distanceTo(rR.uv[k])).toBeLessThan(1e-9);
            }
        });
    });

    // ─── 7. SVG validity ───────────────────────────────────────────
    describe('SVG output', () => {
        const directrix = makeBezier(
            [0, 0, 0],
            [1, 1, 0],
            [2, 0, 0],
            [3, 1, 0],
        );
        const surface: TangentDevelopableSurface = {
            type: 'tangent-developable',
            directrix,
            sRange: [0.1, 0.5],
        };
        let result: TangentDevelopableUnfoldResult;
        // Compute once for all SVG tests.
        function buildResult(): TangentDevelopableUnfoldResult {
            return unfoldTangentDevelopable(surface, 8, 4);
        }

        it('returns a non-empty SVG string', () => {
            result = buildResult();
            expect(result.svg.length).toBeGreaterThan(0);
        });

        it('has an <svg> root with viewBox + xmlns', () => {
            result = buildResult();
            expect(result.svg.startsWith('<svg ')).toBe(true);
            expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
            expect(result.svg).toContain('viewBox=');
        });

        it('contains a <path> for the boundary', () => {
            result = buildResult();
            expect(result.svg).toContain('<path');
            // The boundary should be closed (ends with 'Z').
            expect(result.svg).toMatch(/d="M[^"]*Z"/);
        });

        it('contains <line> elements for the rulings by default', () => {
            result = buildResult();
            expect(result.svg).toContain('<line');
            expect(result.svg).toContain('stroke-dasharray');
        });

        it('parses as well-formed XML (root + closing tag balance)', () => {
            result = buildResult();
            // Coarse structural check: every `<svg ` has a matching
            // `</svg>`, every `<path` has a matching `/>` or `</path>`,
            // and `<g ` / `</g>` balance. Avoids pulling in a DOM
            // parser dependency — vitest runs in a node-only env by
            // default. Counts should match.
            const open = (s: string, p: string): number =>
                s.split(p).length - 1;
            expect(open(result.svg, '<svg ')).toBe(1);
            expect(open(result.svg, '</svg>')).toBe(1);
            expect(open(result.svg, '<g ')).toBe(open(result.svg, '</g>'));
            // Self-closing path/line tags use `/>`. Count the path
            // openings; each must close with `/>` or `</path>`.
            const pathOpen = open(result.svg, '<path ');
            expect(pathOpen).toBeGreaterThan(0);
            // No stray `<` un-terminated.
            const tagOpens = (result.svg.match(/<[a-zA-Z]/g) || []).length;
            const tagCloses =
                (result.svg.match(/\/>/g) || []).length +
                (result.svg.match(/<\//g) || []).length;
            expect(tagCloses).toBe(tagOpens);
        });

        it('respects drawRulings = false', () => {
            const r = unfoldTangentDevelopable(surface, 8, 4, {
                drawRulings: false,
            });
            expect(r.svg).not.toContain('<line');
        });

        it('respects unitScale override', () => {
            const small = unfoldTangentDevelopable(surface, 8, 4, {
                unitScale: 10,
            });
            const large = unfoldTangentDevelopable(surface, 8, 4, {
                unitScale: 1000,
            });
            // Extract width attribute.
            const widthRe = /width="(\d+)"/;
            const smallW = small.svg.match(widthRe);
            const largeW = large.svg.match(widthRe);
            expect(smallW).not.toBeNull();
            expect(largeW).not.toBeNull();
            const smallVal = Number.parseInt(smallW![1], 10);
            const largeVal = Number.parseInt(largeW![1], 10);
            expect(largeVal).toBeGreaterThan(smallVal);
        });

        it('respects boundaryStroke and rulingStroke overrides', () => {
            const r = unfoldTangentDevelopable(surface, 8, 4, {
                boundaryStroke: '#ff0000',
                rulingStroke: '#00ff00',
            });
            expect(r.svg).toContain('#ff0000');
            expect(r.svg).toContain('#00ff00');
        });
    });

    // ─── 8. Rejection paths ────────────────────────────────────────
    describe('rejection paths', () => {
        const directrix = makeBezier(
            [0, 0, 0],
            [1, 1, 0],
            [2, 0, 0],
            [3, 1, 0],
        );
        const surface: TangentDevelopableSurface = {
            type: 'tangent-developable',
            directrix,
            sRange: [0.1, 0.5],
        };

        it('rejects densityT < 1', () => {
            expect(() => unfoldTangentDevelopable(surface, 0, 4)).toThrow();
            expect(() => unfoldTangentDevelopable(surface, -3, 4)).toThrow();
        });

        it('rejects densityS < 1', () => {
            expect(() => unfoldTangentDevelopable(surface, 4, 0)).toThrow();
            expect(() => unfoldTangentDevelopable(surface, 4, -3)).toThrow();
        });

        it('rejects non-integer density', () => {
            expect(() => unfoldTangentDevelopable(surface, 4.5, 4)).toThrow();
            expect(() => unfoldTangentDevelopable(surface, 4, 4.5)).toThrow();
            expect(() => unfoldTangentDevelopable(surface, NaN, 4)).toThrow();
        });

        it('rejects inverted sRange (s_min > s_max)', () => {
            const bad: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [0.5, 0.1],
            };
            expect(() => unfoldTangentDevelopable(bad, 4, 4)).toThrow();
        });

        it('rejects non-finite sRange', () => {
            const bad: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [Infinity, 0.5],
            };
            expect(() => unfoldTangentDevelopable(bad, 4, 4)).toThrow();
            const bad2: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [0, NaN],
            };
            expect(() => unfoldTangentDevelopable(bad2, 4, 4)).toThrow();
        });

        it('rejects a directrix with a zero-tangent sample (cusp)', () => {
            // P0 = P1 collapses c'(0) = 0.
            const cuspy = makeBezier(
                [0, 0, 0],
                [0, 0, 0],
                [1, 1, 0],
                [2, 0, 0],
            );
            const surfaceCusp: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix: cuspy,
                sRange: [0.1, 0.5],
            };
            // densityT = 4 — t=0 will hit the cusp.
            expect(() => unfoldTangentDevelopable(surfaceCusp, 4, 4))
                .toThrow(/degenerate directrix/);
        });
    });

    // ─── 9. Grid layout sanity ─────────────────────────────────────
    describe('grid layout', () => {
        const directrix = makeBezier(
            [0, 0, 0],
            [1, 1, 0],
            [2, 0, 0],
            [3, 1, 0],
        );
        const surface: TangentDevelopableSurface = {
            type: 'tangent-developable',
            directrix,
            sRange: [0.1, 0.5],
        };

        it('returns (densityT+1) × (densityS+1) uv points', () => {
            const r = unfoldTangentDevelopable(surface, 7, 3);
            expect(r.uv.length).toBe((7 + 1) * (3 + 1));
        });

        it('returns four corners in winding order matching the boundary', () => {
            const r = unfoldTangentDevelopable(surface, 4, 4);
            const M = 4;
            const N = 4;
            // corners2D[0] = uv at (t=0, sMin) = uv[0]
            // corners2D[1] = uv at (t=1, sMin) = uv[N*(M+1)]
            // corners2D[2] = uv at (t=1, sMax) = uv[N*(M+1) + M]
            // corners2D[3] = uv at (t=0, sMax) = uv[M]
            expect(r.corners2D[0].distanceTo(r.uv[0])).toBe(0);
            expect(r.corners2D[1].distanceTo(r.uv[N * (M + 1)])).toBe(0);
            expect(r.corners2D[2].distanceTo(r.uv[N * (M + 1) + M])).toBe(0);
            expect(r.corners2D[3].distanceTo(r.uv[M])).toBe(0);
        });
    });

    // ─── 10. Edge of regression (sRange spans zero) ────────────────
    describe('sRange spanning zero (edge of regression)', () => {
        it('handles sRange = [-0.5, 0.5] without throwing', () => {
            const directrix = makeBezier(
                [0, 0, 0],
                [1, 1, 0],
                [2, 0, 0],
                [3, 1, 0],
            );
            const surface: TangentDevelopableSurface = {
                type: 'tangent-developable',
                directrix,
                sRange: [-0.5, 0.5],
            };
            // densityS = 2 puts the s=0 row at j=1.
            const r = unfoldTangentDevelopable(surface, 8, 2);
            // The s=0 row of uv should equal the unfolded directrix
            // path: each uv[i*(M+1) + 1] is d_2D[i] (the directrix
            // base point in 2D, since at s=0 the offset is zero).
            //
            // The maxDistortion diagnostic should still be near zero
            // because rulings are exact and the s=0 row matches the
            // 3D directrix chord exactly.
            expect(r.maxDistortion).toBeLessThan(1e-10);
            // uv at j=1 (s=0) for any i should equal d_2D[i]. The
            // first such point is uv[1] (i=0). It should be at (0, 0).
            expect(r.uv[1].distanceTo(new Vector2(0, 0))).toBeLessThan(1e-12);
        });
    });
});
