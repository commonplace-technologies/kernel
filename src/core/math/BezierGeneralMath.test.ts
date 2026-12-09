/**
 * ADR-009 F5b — tests for the general-degree Bezier math substrate.
 *
 * Covers:
 *   1. Identity at `n = 3` — sample equivalence to existing cubic
 *      math primitives within 1e-9.
 *   2. Degree elevation produces a curve sampling identically (both
 *      rational and non-rational).
 *   3. Cross-type round-trips between general and the kernel's cubic
 *      types.
 *   4. Tessellation count, endpoint identity, and uniform spacing.
 *   5. Rational reduces to non-rational at `w ≡ 1`.
 *   6. Rejection paths: mismatched array lengths, non-positive
 *      weights, degree < 1.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    pointOnBezier,
    bezierTangentAt,
    tessellateBezier,
} from './BezierMath';
import {
    pointOnRationalBezier,
    rationalBezierTangentAt,
    tessellateRationalBezier,
} from './RationalBezierMath';
import {
    pointOnBezierGeneral,
    pointOnRationalBezierGeneral,
    bezierGeneralTangentAt,
    rationalBezierGeneralTangentAt,
    tessellateBezierGeneral,
    tessellateRationalBezierGeneral,
    degreeElevateBezierGeneral,
    degreeElevateRationalBezierGeneral,
    bezierCubicToGeneral,
    rationalBezierCubicToGeneral,
    bezierGeneralToCubic,
    rationalBezierGeneralToCubic,
    type BezierGeneral,
    type RationalBezierGeneral,
} from './BezierGeneralMath';
import type { BezierCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';

// ─── Fixtures ──────────────────────────────────────────────────────

function makeSCurveCubic(): BezierCurve {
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

function makeRationalSCurveCubic(): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(3, 2, 0),
            new Vector3(4, 0, 0),
        ],
        weights: [1, 2, 0.5, 1.5],
    };
}

function makeQuartic(): BezierGeneral {
    return {
        type: 'bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 2),
            new Vector3(2, 0, 1),
            new Vector3(3, 0, -1),
            new Vector3(4, 0, 0),
        ],
    };
}

function makeQuinticRational(): RationalBezierGeneral {
    return {
        type: 'rational-bezier-general',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0),
            new Vector3(2, 2, 0),
            new Vector3(3, 1, 0),
            new Vector3(4, 0, 0),
            new Vector3(5, -1, 0),
        ],
        weights: [1, 2, 0.5, 3, 1.5, 1],
    };
}

// ─── Identity at n = 3 ─────────────────────────────────────────────

describe('BezierGeneralMath identity at n = 3', () => {
    it('pointOnBezierGeneral matches pointOnBezier on the same controls', () => {
        const cubic = makeSCurveCubic();
        const general = bezierCubicToGeneral(cubic);
        for (const t of [0, 0.1, 0.25, 0.5, 0.7, 0.9, 1]) {
            const a = pointOnBezier(cubic, t);
            const b = pointOnBezierGeneral(general, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-9);
        }
    });

    it('pointOnRationalBezierGeneral matches pointOnRationalBezier on the same controls + weights', () => {
        const cubic = makeRationalSCurveCubic();
        const general = rationalBezierCubicToGeneral(cubic);
        for (const t of [0, 0.15, 0.5, 0.85, 1]) {
            const a = pointOnRationalBezier(cubic, t);
            const b = pointOnRationalBezierGeneral(general, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-9);
        }
    });

    it('bezierGeneralTangentAt direction matches bezierTangentAt on the same controls', () => {
        const cubic = makeSCurveCubic();
        const general = bezierCubicToGeneral(cubic);
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const cubicTangent = bezierTangentAt(cubic, t);
            const generalTangent = bezierGeneralTangentAt(general, t).normalize();
            expect(cubicTangent.distanceTo(generalTangent)).toBeLessThan(1e-9);
        }
    });

    it('rationalBezierGeneralTangentAt direction matches rationalBezierTangentAt', () => {
        const cubic = makeRationalSCurveCubic();
        const general = rationalBezierCubicToGeneral(cubic);
        for (const t of [0.1, 0.4, 0.6, 0.9]) {
            const cubicTangent = rationalBezierTangentAt(cubic, t);
            const generalTangent = rationalBezierGeneralTangentAt(general, t).normalize();
            expect(cubicTangent.distanceTo(generalTangent)).toBeLessThan(1e-9);
        }
    });

    it('tessellateBezierGeneral matches tessellateBezier sample-for-sample', () => {
        const cubic = makeSCurveCubic();
        const general = bezierCubicToGeneral(cubic);
        const a = tessellateBezier(cubic, 16);
        const b = tessellateBezierGeneral(general, 16);
        expect(a.length).toBe(b.length);
        for (let i = 0; i < a.length; i++) {
            expect(a[i].distanceTo(b[i])).toBeLessThan(1e-9);
        }
    });

    it('tessellateRationalBezierGeneral matches tessellateRationalBezier', () => {
        const cubic = makeRationalSCurveCubic();
        const general = rationalBezierCubicToGeneral(cubic);
        const a = tessellateRationalBezier(cubic, 12);
        const b = tessellateRationalBezierGeneral(general, 12);
        expect(a.length).toBe(b.length);
        for (let i = 0; i < a.length; i++) {
            expect(a[i].distanceTo(b[i])).toBeLessThan(1e-9);
        }
    });
});

// ─── Endpoint identity ─────────────────────────────────────────────

describe('Endpoint identity', () => {
    it('pointOnBezierGeneral at t=0 returns P_0', () => {
        const c = makeQuartic();
        const p = pointOnBezierGeneral(c, 0);
        expect(p.distanceTo(c.controls[0])).toBeLessThan(1e-14);
    });

    it('pointOnBezierGeneral at t=1 returns P_n', () => {
        const c = makeQuartic();
        const p = pointOnBezierGeneral(c, 1);
        expect(p.distanceTo(c.controls[4])).toBeLessThan(1e-14);
    });

    it('pointOnRationalBezierGeneral at t=0 returns P_0', () => {
        const c = makeQuinticRational();
        const p = pointOnRationalBezierGeneral(c, 0);
        expect(p.distanceTo(c.controls[0])).toBeLessThan(1e-12);
    });

    it('pointOnRationalBezierGeneral at t=1 returns P_n', () => {
        const c = makeQuinticRational();
        const p = pointOnRationalBezierGeneral(c, 1);
        expect(p.distanceTo(c.controls[5])).toBeLessThan(1e-12);
    });
});

// ─── Closed-form correctness at low n ─────────────────────────────

describe('Closed-form correctness', () => {
    it('linear (n=1) Bezier interpolates the two control points', () => {
        const c: BezierGeneral = {
            type: 'bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(4, 2, 0)],
        };
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const p = pointOnBezierGeneral(c, t);
            expect(p.x).toBeCloseTo(4 * t, 10);
            expect(p.y).toBeCloseTo(2 * t, 10);
            expect(p.z).toBeCloseTo(0, 10);
        }
    });

    it('quadratic (n=2) Bezier matches Bernstein evaluation', () => {
        const c: BezierGeneral = {
            type: 'bezier-general',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(2, 4, 0),
                new Vector3(4, 0, 0),
            ],
        };
        for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
            const s = 1 - t;
            const expected = new Vector3()
                .addScaledVector(c.controls[0], s * s)
                .addScaledVector(c.controls[1], 2 * s * t)
                .addScaledVector(c.controls[2], t * t);
            const got = pointOnBezierGeneral(c, t);
            expect(got.distanceTo(expected)).toBeLessThan(1e-12);
        }
    });

    it('quartic (n=4) Bezier matches Bernstein evaluation at t=0.5', () => {
        const c = makeQuartic();
        // At t = 0.5, Bernstein basis values for n=4 are
        //   (1/16, 4/16, 6/16, 4/16, 1/16).
        const expected = new Vector3()
            .addScaledVector(c.controls[0], 1 / 16)
            .addScaledVector(c.controls[1], 4 / 16)
            .addScaledVector(c.controls[2], 6 / 16)
            .addScaledVector(c.controls[3], 4 / 16)
            .addScaledVector(c.controls[4], 1 / 16);
        const got = pointOnBezierGeneral(c, 0.5);
        expect(got.distanceTo(expected)).toBeLessThan(1e-12);
    });
});

// ─── Degree elevation ──────────────────────────────────────────────

describe('degreeElevateBezierGeneral', () => {
    it('elevates degree by exactly 1', () => {
        const c = makeQuartic();
        const elevated = degreeElevateBezierGeneral(c);
        expect(elevated.controls.length).toBe(c.controls.length + 1);
    });

    it('elevated curve samples identically to the original', () => {
        const c = makeQuartic();
        const elevated = degreeElevateBezierGeneral(c);
        for (const t of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
            const a = pointOnBezierGeneral(c, t);
            const b = pointOnBezierGeneral(elevated, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-12);
        }
    });

    it('preserves the endpoints exactly', () => {
        const c = makeQuartic();
        const elevated = degreeElevateBezierGeneral(c);
        expect(elevated.controls[0].distanceTo(c.controls[0])).toBeLessThan(1e-14);
        expect(elevated.controls[elevated.controls.length - 1].distanceTo(
            c.controls[c.controls.length - 1],
        )).toBeLessThan(1e-14);
    });

    it('can be applied iteratively without drift', () => {
        const c = makeQuartic();
        let elevated: BezierGeneral = c;
        for (let i = 0; i < 4; i++) {
            elevated = degreeElevateBezierGeneral(elevated);
        }
        expect(elevated.controls.length).toBe(c.controls.length + 4);
        for (const t of [0.2, 0.5, 0.8]) {
            const a = pointOnBezierGeneral(c, t);
            const b = pointOnBezierGeneral(elevated, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-10);
        }
    });
});

describe('degreeElevateRationalBezierGeneral', () => {
    it('elevates degree by exactly 1', () => {
        const c = makeQuinticRational();
        const elevated = degreeElevateRationalBezierGeneral(c);
        expect(elevated.controls.length).toBe(c.controls.length + 1);
        expect(elevated.weights.length).toBe(c.weights.length + 1);
    });

    it('elevated curve samples identically to the original', () => {
        const c = makeQuinticRational();
        const elevated = degreeElevateRationalBezierGeneral(c);
        for (const t of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
            const a = pointOnRationalBezierGeneral(c, t);
            const b = pointOnRationalBezierGeneral(elevated, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-12);
        }
    });

    it('preserves endpoint controls and weights', () => {
        const c = makeQuinticRational();
        const elevated = degreeElevateRationalBezierGeneral(c);
        const last = elevated.controls.length - 1;
        expect(elevated.controls[0].distanceTo(c.controls[0])).toBeLessThan(1e-14);
        expect(elevated.controls[last].distanceTo(c.controls[c.controls.length - 1]))
            .toBeLessThan(1e-14);
        expect(elevated.weights[0]).toBeCloseTo(c.weights[0], 14);
        expect(elevated.weights[last]).toBeCloseTo(c.weights[c.weights.length - 1], 14);
    });
});

// ─── Rational reduces to non-rational at w ≡ 1 ─────────────────────

describe('Rational reduces to non-rational at uniform weights', () => {
    it('pointOnRationalBezierGeneral at w ≡ 1 matches pointOnBezierGeneral', () => {
        const controls = makeQuartic().controls;
        const nonRational: BezierGeneral = { type: 'bezier-general', controls };
        const rational: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls,
            weights: [1, 1, 1, 1, 1],
        };
        for (const t of [0.1, 0.4, 0.6, 0.9]) {
            const a = pointOnBezierGeneral(nonRational, t);
            const b = pointOnRationalBezierGeneral(rational, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-12);
        }
    });

    it('rationalBezierGeneralTangentAt at w ≡ 1 has the same direction as bezierGeneralTangentAt', () => {
        const controls = makeQuartic().controls;
        const nonRational: BezierGeneral = { type: 'bezier-general', controls };
        const rational: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls,
            weights: [1, 1, 1, 1, 1],
        };
        for (const t of [0.25, 0.5, 0.75]) {
            const a = bezierGeneralTangentAt(nonRational, t).normalize();
            const b = rationalBezierGeneralTangentAt(rational, t).normalize();
            expect(a.distanceTo(b)).toBeLessThan(1e-10);
        }
    });

    it('rational with all weights = 17 still matches non-rational (uniform constant scale)', () => {
        const controls = makeQuartic().controls;
        const nonRational: BezierGeneral = { type: 'bezier-general', controls };
        const rational: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls,
            weights: [17, 17, 17, 17, 17],
        };
        for (const t of [0.2, 0.5, 0.8]) {
            const a = pointOnBezierGeneral(nonRational, t);
            const b = pointOnRationalBezierGeneral(rational, t);
            expect(a.distanceTo(b)).toBeLessThan(1e-12);
        }
    });
});

// ─── Tessellation ──────────────────────────────────────────────────

describe('Tessellation', () => {
    it('produces segments + 1 samples', () => {
        const c = makeQuartic();
        for (const segments of [1, 2, 8, 32, 100]) {
            expect(tessellateBezierGeneral(c, segments).length).toBe(segments + 1);
        }
    });

    it('includes both endpoints exactly', () => {
        const c = makeQuartic();
        const samples = tessellateBezierGeneral(c, 4);
        expect(samples[0].distanceTo(c.controls[0])).toBeLessThan(1e-14);
        expect(samples[samples.length - 1].distanceTo(c.controls[c.controls.length - 1]))
            .toBeLessThan(1e-14);
    });

    it('rational tessellation produces segments + 1 samples', () => {
        const c = makeQuinticRational();
        for (const segments of [2, 5, 20]) {
            expect(tessellateRationalBezierGeneral(c, segments).length).toBe(segments + 1);
        }
    });

    it('rejects segments < 1', () => {
        const c = makeQuartic();
        expect(() => tessellateBezierGeneral(c, 0)).toThrow();
        expect(() => tessellateBezierGeneral(c, -3)).toThrow();
    });

    it('rejects non-integer segments', () => {
        const c = makeQuartic();
        expect(() => tessellateBezierGeneral(c, 3.5)).toThrow();
        expect(() => tessellateBezierGeneral(c, NaN)).toThrow();
    });

    it('rejects segments < 1 in rational tessellation', () => {
        const c = makeQuinticRational();
        expect(() => tessellateRationalBezierGeneral(c, 0)).toThrow();
        expect(() => tessellateRationalBezierGeneral(c, NaN)).toThrow();
    });
});

// ─── Cross-type conversions ────────────────────────────────────────

describe('Cross-type conversions', () => {
    it('bezierCubicToGeneral round-trips through bezierGeneralToCubic', () => {
        const original = makeSCurveCubic();
        const general = bezierCubicToGeneral(original);
        const back = bezierGeneralToCubic(general);
        for (let i = 0; i < 4; i++) {
            expect(back.controls[i].distanceTo(original.controls[i])).toBeLessThan(1e-14);
        }
        expect(back.type).toBe('bezier-cubic');
    });

    it('rationalBezierCubicToGeneral round-trips through rationalBezierGeneralToCubic', () => {
        const original = makeRationalSCurveCubic();
        const general = rationalBezierCubicToGeneral(original);
        const back = rationalBezierGeneralToCubic(general);
        for (let i = 0; i < 4; i++) {
            expect(back.controls[i].distanceTo(original.controls[i])).toBeLessThan(1e-14);
            expect(back.weights[i]).toBeCloseTo(original.weights[i], 14);
        }
        expect(back.type).toBe('rational-bezier-cubic');
    });

    it('bezierGeneralToCubic rejects degree != 3 (quartic input)', () => {
        const quartic = makeQuartic();
        expect(() => bezierGeneralToCubic(quartic)).toThrow(/degree === 3/);
    });

    it('bezierGeneralToCubic rejects degree != 3 (linear input)', () => {
        const linear: BezierGeneral = {
            type: 'bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 0)],
        };
        expect(() => bezierGeneralToCubic(linear)).toThrow(/degree === 3/);
    });

    it('rationalBezierGeneralToCubic rejects degree != 3', () => {
        const quintic = makeQuinticRational();
        expect(() => rationalBezierGeneralToCubic(quintic)).toThrow(/degree === 3/);
    });

    it('bezierCubicToGeneral returns deep-clone of controls (no shared mutation)', () => {
        const original = makeSCurveCubic();
        const general = bezierCubicToGeneral(original);
        general.controls[0].x = 9999;
        expect(original.controls[0].x).toBe(0);
    });

    it('rationalBezierCubicToGeneral returns deep-clone of controls', () => {
        const original = makeRationalSCurveCubic();
        const general = rationalBezierCubicToGeneral(original);
        general.controls[1].y = -555;
        expect(original.controls[1].y).toBe(2);
    });
});

// ─── Rejection paths ───────────────────────────────────────────────

describe('Rejection paths', () => {
    it('rejects degree < 1 (1 control point) in pointOnBezierGeneral', () => {
        const c: BezierGeneral = {
            type: 'bezier-general',
            controls: [new Vector3(0, 0, 0)],
        };
        expect(() => pointOnBezierGeneral(c, 0.5)).toThrow(/degree must be ≥ 1/);
    });

    it('rejects degree < 1 in pointOnRationalBezierGeneral', () => {
        const c: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls: [new Vector3(0, 0, 0)],
            weights: [1],
        };
        expect(() => pointOnRationalBezierGeneral(c, 0.5)).toThrow(/degree must be ≥ 1/);
    });

    it('rejects weights.length !== controls.length', () => {
        const c: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0)],
            weights: [1, 1],
        };
        expect(() => pointOnRationalBezierGeneral(c, 0.5)).toThrow(/weights\.length/);
    });

    it('rejects non-positive weights', () => {
        const c: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0)],
            weights: [1, 0, 1],
        };
        expect(() => pointOnRationalBezierGeneral(c, 0.5)).toThrow(/strictly positive/);
    });

    it('rejects negative weights', () => {
        const c: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0)],
            weights: [1, -2, 1],
        };
        expect(() => pointOnRationalBezierGeneral(c, 0.5)).toThrow(/strictly positive/);
    });

    it('rejects NaN weights', () => {
        const c: RationalBezierGeneral = {
            type: 'rational-bezier-general',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 0)],
            weights: [1, NaN],
        };
        expect(() => pointOnRationalBezierGeneral(c, 0.5)).toThrow(/strictly positive/);
    });

    it('rejects degree-elevation on degenerate (degree 0) input', () => {
        const c: BezierGeneral = {
            type: 'bezier-general',
            controls: [new Vector3(0, 0, 0)],
        };
        expect(() => degreeElevateBezierGeneral(c)).toThrow();
    });
});
