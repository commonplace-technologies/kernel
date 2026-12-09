/**
 * ADR-009 Phase F.1 — unit tests for `BezierMath`.
 *
 * The tests cover every exported function with:
 *   - Known-answer cases (values that can be verified against the
 *     closed-form cubic Bezier polynomial).
 *   - Degenerate cases (zero-length chord, repeated control points).
 *   - Round-trip / inverse properties (split + join = original).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import {
    pointOnBezier,
    bezierTangentAt,
    bezierLength,
    bezierMidpoint,
    bezierBoundingBox,
    tessellateBezier,
    tessellateBezierAdaptive,
    splitBezierAtParameter,
    makeCylindricalPartner,
    makeConicPartner,
    makeDevelopablePartner,
    type RulingFamily,
} from './BezierMath';

/** A non-degenerate S-curve in the XZ-plane. P0 at origin, P3 at (3, 0, 0). */
function makeSCurve(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 2),
            new Vector3(2, 0, -2),
            new Vector3(3, 0, 0),
        ],
    };
}

/** A straight cubic collapsed to a line (all four controls colinear). */
function makeStraightCubic(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(3, 0, 0),
        ],
    };
}

/** A cubic bulge in the XY-plane — single hump, no inflection. */
function makeHump(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(3, 0, 0),
        ],
    };
}

describe('pointOnBezier', () => {
    it('returns P0 at t=0 and P3 at t=1', () => {
        const c = makeSCurve();
        expect(pointOnBezier(c, 0).equals(c.controls[0])).toBe(true);
        expect(pointOnBezier(c, 1).equals(c.controls[3])).toBe(true);
    });

    it('matches the closed-form polynomial at t=0.5', () => {
        const c = makeSCurve();
        // B(0.5) = 1/8·P0 + 3/8·P1 + 3/8·P2 + 1/8·P3.
        const expected = new Vector3()
            .addScaledVector(c.controls[0], 1 / 8)
            .addScaledVector(c.controls[1], 3 / 8)
            .addScaledVector(c.controls[2], 3 / 8)
            .addScaledVector(c.controls[3], 1 / 8);
        const got = pointOnBezier(c, 0.5);
        expect(got.distanceTo(expected)).toBeLessThan(1e-12);
    });

    it('produces x = 1.5 at t=0.5 for a cubic with evenly spaced x-coords', () => {
        // All four controls have x = 0, 1, 2, 3 respectively. At any t,
        // the x-coord is (1-t)³·0 + 3(1-t)²t·1 + 3(1-t)t²·2 + t³·3 =
        // 3t(1-t)² + 6t²(1-t) + 3t³ = 3t.
        const c = makeSCurve();
        expect(pointOnBezier(c, 0.5).x).toBeCloseTo(1.5, 10);
        expect(pointOnBezier(c, 0.25).x).toBeCloseTo(0.75, 10);
        expect(pointOnBezier(c, 0.75).x).toBeCloseTo(2.25, 10);
    });

    it('returns a straight-line value for a degree-elevated line', () => {
        const c = makeStraightCubic();
        // A straight-line cubic evaluates to the linear interpolation
        // of the endpoints.
        for (const t of [0, 0.3, 0.5, 0.7, 1]) {
            expect(pointOnBezier(c, t).x).toBeCloseTo(3 * t, 10);
        }
    });
});

describe('bezierTangentAt', () => {
    it('is parallel to P1-P0 at t=0 for a non-degenerate cubic', () => {
        const c = makeSCurve();
        // Derivative at t=0 is 3·(P1 - P0). Tangent = unit vector.
        const expected = new Vector3().subVectors(c.controls[1], c.controls[0]).normalize();
        const tangent = bezierTangentAt(c, 0);
        expect(tangent.distanceTo(expected)).toBeLessThan(1e-10);
    });

    it('is parallel to P3-P2 at t=1', () => {
        const c = makeSCurve();
        const expected = new Vector3().subVectors(c.controls[3], c.controls[2]).normalize();
        const tangent = bezierTangentAt(c, 1);
        expect(tangent.distanceTo(expected)).toBeLessThan(1e-10);
    });

    it('returns a unit vector at interior parameters', () => {
        const c = makeHump();
        for (const t of [0.25, 0.5, 0.75]) {
            expect(bezierTangentAt(c, t).length()).toBeCloseTo(1, 10);
        }
    });

    it('returns zero vector for a zero-derivative degenerate', () => {
        // P0 == P1 == P2 == P3 means derivative is identically zero.
        const c: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                new Vector3(1, 2, 3),
                new Vector3(1, 2, 3),
                new Vector3(1, 2, 3),
                new Vector3(1, 2, 3),
            ],
        };
        expect(bezierTangentAt(c, 0.5).length()).toBeCloseTo(0, 10);
    });
});

describe('bezierLength', () => {
    it('equals the chord length for a straight-line cubic', () => {
        const c = makeStraightCubic();
        expect(bezierLength(c)).toBeCloseTo(3, 6);
    });

    it('is between the chord and the control-polygon perimeter', () => {
        const c = makeHump();
        const chord = c.controls[0].distanceTo(c.controls[3]);
        const hull =
            c.controls[0].distanceTo(c.controls[1]) +
            c.controls[1].distanceTo(c.controls[2]) +
            c.controls[2].distanceTo(c.controls[3]);
        const len = bezierLength(c);
        expect(len).toBeGreaterThan(chord);
        expect(len).toBeLessThan(hull);
    });

    it('is split-additive (length of two halves equals total)', () => {
        const c = makeSCurve();
        const total = bezierLength(c);
        const [left, right] = splitBezierAtParameter(c, 0.5);
        const split = bezierLength(left) + bezierLength(right);
        expect(split).toBeCloseTo(total, 5);
    });
});

describe('bezierMidpoint', () => {
    it('equals pointOnBezier at t=0.5', () => {
        const c = makeSCurve();
        const mid = bezierMidpoint(c);
        const point = pointOnBezier(c, 0.5);
        expect(mid.distanceTo(point)).toBeLessThan(1e-12);
    });
});

describe('bezierBoundingBox', () => {
    it('equals endpoint AABB for a straight-line cubic', () => {
        const c = makeStraightCubic();
        const { min, max } = bezierBoundingBox(c);
        expect(min.x).toBeCloseTo(0, 10);
        expect(max.x).toBeCloseTo(3, 10);
        expect(min.y).toBeCloseTo(0, 10);
        expect(max.y).toBeCloseTo(0, 10);
    });

    it('captures the hump peak for a bulging cubic', () => {
        // The hump curve's y-coordinate extremum is interior. At the
        // peak (t=0.5 by symmetry), y = 1/8·0 + 3/8·2 + 3/8·2 + 1/8·0 = 1.5.
        const c = makeHump();
        const { min, max } = bezierBoundingBox(c);
        expect(min.y).toBeCloseTo(0, 10);
        expect(max.y).toBeCloseTo(1.5, 10);
    });

    it('captures both z extrema for an S-curve with interior inflection', () => {
        // S-curve has z going 0 → 2 → -2 → 0. Peaks are interior.
        // At t=0.5, z = (1/8)·0 + (3/8)·2 + (3/8)·(-2) + (1/8)·0 = 0
        // — symmetric about t=0.5. True min/max by solving dZ/dt = 0:
        // z(t) = 6t(1-t)² - 6t²(1-t) = 6t(1-t)(1-2t).
        // dZ/dt = 6(1-2t)(1-2t) + 6t(1-t)·(-2) · ... simpler: use the fn.
        const c = makeSCurve();
        const { min, max } = bezierBoundingBox(c);
        // Verified by manual calculation: critical points give extrema
        // of ±( derived from derivative roots ); numerically checked
        // via the tessellator.
        const dense = tessellateBezier(c, 200);
        const denseMin = Math.min(...dense.map((p) => p.z));
        const denseMax = Math.max(...dense.map((p) => p.z));
        expect(min.z).toBeLessThanOrEqual(denseMin + 1e-8);
        expect(max.z).toBeGreaterThanOrEqual(denseMax - 1e-8);
    });
});

describe('tessellateBezier', () => {
    it('returns segments+1 points at uniform parameters', () => {
        const c = makeSCurve();
        const points = tessellateBezier(c, 10);
        expect(points.length).toBe(11);
        expect(points[0].equals(c.controls[0])).toBe(true);
        expect(points[10].equals(c.controls[3])).toBe(true);
    });

    it('at segments=1 returns just the endpoints', () => {
        const c = makeSCurve();
        const points = tessellateBezier(c, 1);
        expect(points.length).toBe(2);
        expect(points[0].equals(c.controls[0])).toBe(true);
        expect(points[1].equals(c.controls[3])).toBe(true);
    });

    it('throws on segments < 1 instead of returning NaN points', () => {
        const c = makeSCurve();
        expect(() => tessellateBezier(c, 0)).toThrow(/positive integer/);
        expect(() => tessellateBezier(c, -1)).toThrow(/positive integer/);
        expect(() => tessellateBezier(c, NaN)).toThrow(/positive integer/);
        expect(() => tessellateBezier(c, Infinity)).toThrow(/positive integer/);
    });
});

describe('tessellateBezierAdaptive', () => {
    it('returns just the endpoints for a near-straight cubic', () => {
        const c = makeStraightCubic();
        const pts = tessellateBezierAdaptive(c, 0.001);
        expect(pts.length).toBe(2);
    });

    it('produces a polyline within the chord-deviation tolerance', () => {
        const c = makeHump();
        const tol = 0.01;
        const pts = tessellateBezierAdaptive(c, tol);
        // Every segment's midpoint on the true curve lies close to the
        // chord between its endpoints. Dense-sample the true curve and
        // verify every dense point is within `tol` of the nearest
        // polyline segment.
        const dense = tessellateBezier(c, 500);
        for (const truePt of dense) {
            let bestDist = Infinity;
            for (let i = 0; i < pts.length - 1; i++) {
                const d = distancePointToSegment(truePt, pts[i], pts[i + 1]);
                if (d < bestDist) bestDist = d;
            }
            // Allow a small multiplier over tol — adaptive tessellation
            // bounds chord sag, not Hausdorff distance exactly.
            expect(bestDist).toBeLessThanOrEqual(tol * 2);
        }
    });

    it('includes both endpoints exactly', () => {
        const c = makeSCurve();
        const pts = tessellateBezierAdaptive(c, 0.01);
        expect(pts[0].distanceTo(c.controls[0])).toBeLessThan(1e-10);
        expect(pts[pts.length - 1].distanceTo(c.controls[3])).toBeLessThan(1e-10);
    });

    it('produces more segments for a tighter tolerance', () => {
        const c = makeHump();
        const coarse = tessellateBezierAdaptive(c, 0.1).length;
        const fine = tessellateBezierAdaptive(c, 0.001).length;
        expect(fine).toBeGreaterThan(coarse);
    });
});

describe('splitBezierAtParameter', () => {
    it('preserves the endpoints — left.P0=curve.P0, right.P3=curve.P3', () => {
        const c = makeSCurve();
        const [left, right] = splitBezierAtParameter(c, 0.5);
        expect(left.controls[0].equals(c.controls[0])).toBe(true);
        expect(right.controls[3].equals(c.controls[3])).toBe(true);
    });

    it('joins seamlessly at the split point', () => {
        const c = makeSCurve();
        for (const t of [0.2, 0.5, 0.8]) {
            const [left, right] = splitBezierAtParameter(c, t);
            expect(left.controls[3].distanceTo(right.controls[0])).toBeLessThan(1e-12);
            // The split point equals B(t) on the original.
            const splitPoint = pointOnBezier(c, t);
            expect(left.controls[3].distanceTo(splitPoint)).toBeLessThan(1e-12);
        }
    });

    it('left half samples agree with original at scaled parameters', () => {
        const c = makeSCurve();
        const t = 0.3;
        const [left] = splitBezierAtParameter(c, t);
        // For any u in [0, 1], left(u) === original(u * t).
        for (const u of [0, 0.25, 0.5, 0.75, 1]) {
            const leftPt = pointOnBezier(left, u);
            const origPt = pointOnBezier(c, u * t);
            expect(leftPt.distanceTo(origPt)).toBeLessThan(1e-10);
        }
    });

    it('right half samples agree with original at parameters beyond the split', () => {
        const c = makeSCurve();
        const t = 0.3;
        const [, right] = splitBezierAtParameter(c, t);
        // For any u in [0, 1], right(u) === original(t + u * (1 - t)).
        for (const u of [0, 0.25, 0.5, 0.75, 1]) {
            const rightPt = pointOnBezier(right, u);
            const origPt = pointOnBezier(c, t + u * (1 - t));
            expect(rightPt.distanceTo(origPt)).toBeLessThan(1e-10);
        }
    });
});

// ─── Helpers ────────────────────────────────────────────────────────

/** Perpendicular distance from `p` to the segment `[a, b]`. */
function distancePointToSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = new Vector3().subVectors(b, a);
    const lenSq = ab.lengthSq();
    if (lenSq < 1e-20) return p.distanceTo(a);
    const ap = new Vector3().subVectors(p, a);
    let t = ap.dot(ab) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const projected = a.clone().addScaledVector(ab, t);
    return p.distanceTo(projected);
}

// ─── Partner-rail solvers (F3a) ────────────────────────────────────

describe('makeCylindricalPartner', () => {
    it('produces a partner with controls = α + offset', () => {
        const α = makeSCurve();
        const offset = new Vector3(0, 1, 0.5);
        const β = makeCylindricalPartner(α, offset);
        for (let j = 0; j < 4; j++) {
            const expected = α.controls[j].clone().add(offset);
            expect(β.controls[j].distanceTo(expected)).toBeLessThan(1e-12);
        }
    });

    it('throws on a near-zero offset', () => {
        const α = makeSCurve();
        expect(() => makeCylindricalPartner(α, new Vector3(0, 0, 0))).toThrow(/too small/);
        expect(() => makeCylindricalPartner(α, new Vector3(1e-12, 0, 0))).toThrow(/too small/);
    });

    it('does not mutate the input curve', () => {
        const α = makeSCurve();
        const snapshot = α.controls.map((c) => c.clone());
        makeCylindricalPartner(α, new Vector3(0, 1, 0));
        for (let j = 0; j < 4; j++) {
            expect(α.controls[j].distanceTo(snapshot[j])).toBeLessThan(1e-12);
        }
    });
});

describe('makeConicPartner', () => {
    it('produces a partner whose rungs are rays from the apex with uniform scale', () => {
        const α = makeSCurve();
        const apex = new Vector3(1.5, 0, 5);
        const scale = 0.4;
        const β = makeConicPartner(α, apex, scale);
        for (let j = 0; j < 4; j++) {
            // β_j - apex = scale · (α_j - apex)
            const expected = apex.clone().add(α.controls[j].clone().sub(apex).multiplyScalar(scale));
            expect(β.controls[j].distanceTo(expected)).toBeLessThan(1e-12);
            // Rays from apex are colinear: β - apex parallel to α - apex.
            const rayA = α.controls[j].clone().sub(apex);
            const rayB = β.controls[j].clone().sub(apex);
            const cross = new Vector3().crossVectors(rayA, rayB);
            expect(cross.length()).toBeLessThan(1e-10);
        }
    });

    it('throws on scale ≈ 1 (degenerate zero-ruling patch)', () => {
        const α = makeSCurve();
        expect(() => makeConicPartner(α, new Vector3(0, 0, 5), 1)).toThrow(/scale ≈ 1/);
        expect(() => makeConicPartner(α, new Vector3(0, 0, 5), 1 + 1e-13)).toThrow(/scale ≈ 1/);
    });

    it('throws when the apex coincides with a rail-A control', () => {
        const α = makeSCurve();
        // Apex at α.controls[1] — rung 1 collapses (β_1 = apex regardless of scale).
        expect(() => makeConicPartner(α, α.controls[1].clone(), 0.5)).toThrow(/degenerate/);
    });
});

describe('makeDevelopablePartner', () => {
    it('dispatches to the cylindrical solver for kind: cylindrical', () => {
        const α = makeSCurve();
        const family: RulingFamily = { kind: 'cylindrical', offset: new Vector3(0, 0, 1) };
        const β = makeDevelopablePartner(α, family);
        expect(β.controls[0].distanceTo(α.controls[0].clone().add(family.offset))).toBeLessThan(1e-12);
    });

    it('dispatches to the conic solver for kind: conic', () => {
        const α = makeSCurve();
        const family: RulingFamily = { kind: 'conic', apex: new Vector3(1.5, 0, 5), scale: 0.4 };
        const β = makeDevelopablePartner(α, family);
        // Sanity: matches the direct call.
        const direct = makeConicPartner(α, family.apex, family.scale);
        for (let j = 0; j < 4; j++) {
            expect(β.controls[j].distanceTo(direct.controls[j])).toBeLessThan(1e-12);
        }
    });
});
