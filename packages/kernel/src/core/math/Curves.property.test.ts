/**
 * Properties of the curve math: cubic Bézier evaluation and de Casteljau
 * subdivision, the NURBS-to-Bézier decomposition (Boehm's knot
 * insertion) against an independent Cox–de Boor evaluation, circular
 * arcs and ellipses. Each property holds for every curve the generators
 * draw, not only the hand-picked ones of the unit tests.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ArcCurve, BezierCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { arcLength, arcLengthAtParameter, intersectArcArc, intersectLineArc, nearestPointOnArc, parameterAtArcLength, pointOnArc } from './ArcMath';
import { bezierBoundingBox, bezierLength, bezierTangentAt, pointOnBezier, splitBezierAtParameter } from './BezierMath';
import { ellipseFoci, ellipseFromArc, ellipsePrincipalForm, pointOnEllipse } from './EllipseMath';
import { Vector3 } from './linear';
import { decomposeNurbsToRationalBeziers, type NurbsCurveCubic } from './NurbsMath';
import { pointOnRationalBezier } from './RationalBezierMath';

const RUNS = { numRuns: 200 };
const coord = fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true });
const point = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vector3(x, y, z));
const unitT = fc.double({ min: 0, max: 1, noNaN: true });
const bezier = fc.tuple(point, point, point, point).map((c): BezierCurve => ({ type: 'bezier-cubic', controls: c as [Vector3, Vector3, Vector3, Vector3] }));

/** A unit vector, away from the zero vector. */
const direction = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vector3(x, y, z)).filter((v) => v.length() > 1e-3).map((v) => v.normalize());
/** A unit vector square to `n`. */
const squareTo = (n: Vector3, seed: Vector3): Vector3 => {
    const v = seed.clone().sub(n.clone().multiplyScalar(seed.dot(n)));
    return (v.length() > 1e-6 ? v : new Vector3(1, 0, 0).cross(n).length() > 1e-6 ? new Vector3(1, 0, 0).cross(n) : new Vector3(0, 1, 0).cross(n)).normalize();
};
const arc = fc.tuple(point, direction, direction, fc.double({ min: 0.01, max: 50, noNaN: true }), fc.double({ min: -Math.PI, max: Math.PI, noNaN: true }), fc.double({ min: -2 * Math.PI, max: 2 * Math.PI, noNaN: true }))
    .filter(([, , , , , sweep]) => Math.abs(sweep) > 1e-3)
    .map(([center, normal, seed, radius, startAngle, sweepAngle]): ArcCurve => ({ type: 'arc', center, normal, radius, startAngle, sweepAngle, refAxis: squareTo(normal, seed) }));

const near = (a: Vector3, b: Vector3, scale: number, rel = 1e-9) => expect(a.distanceTo(b)).toBeLessThanOrEqual(rel * Math.max(1, scale));
const size = (c: BezierCurve) => Math.max(...c.controls.map((p) => Math.abs(p.x) + Math.abs(p.y) + Math.abs(p.z)));

describe('cubic Bézier curves', () => {
    it('start at P0 and end at P3', () => {
        fc.assert(fc.property(bezier, (c) => {
            near(pointOnBezier(c, 0), c.controls[0], size(c));
            near(pointOnBezier(c, 1), c.controls[3], size(c));
        }), RUNS);
    });

    it('de Casteljau subdivision at t: the halves trace the curve over [0, t] and [t, 1]', () => {
        fc.assert(fc.property(bezier, fc.double({ min: 0.01, max: 0.99, noNaN: true }), unitT, (c, t, s) => {
            const [left, right] = splitBezierAtParameter(c, t);
            near(pointOnBezier(left, s), pointOnBezier(c, t * s), size(c));
            near(pointOnBezier(right, s), pointOnBezier(c, t + (1 - t) * s), size(c));
        }), RUNS);
    });

    it('lie inside their bounding box', () => {
        fc.assert(fc.property(bezier, unitT, (c, t) => {
            const { min, max } = bezierBoundingBox(c);
            const p = pointOnBezier(c, t);
            const slack = 1e-9 * Math.max(1, size(c));
            expect(p.x).toBeGreaterThanOrEqual(min.x - slack);
            expect(p.y).toBeGreaterThanOrEqual(min.y - slack);
            expect(p.z).toBeGreaterThanOrEqual(min.z - slack);
            expect(p.x).toBeLessThanOrEqual(max.x + slack);
            expect(p.y).toBeLessThanOrEqual(max.y + slack);
            expect(p.z).toBeLessThanOrEqual(max.z + slack);
        }), RUNS);
    });

    it('are no shorter than their chord and no longer than their control polygon', () => {
        fc.assert(fc.property(bezier, (c) => {
            const L = bezierLength(c);
            const [p0, p1, p2, p3] = c.controls;
            const slack = 1e-6 * Math.max(1, size(c));
            expect(L).toBeGreaterThanOrEqual(p0.distanceTo(p3) - slack);
            expect(L).toBeLessThanOrEqual(p0.distanceTo(p1) + p1.distanceTo(p2) + p2.distanceTo(p3) + slack);
        }), RUNS);
    });

    it('have a tangent along the central difference of nearby points', () => {
        fc.assert(fc.property(bezier, fc.double({ min: 0.05, max: 0.95, noNaN: true }), (c, t) => {
            const h = 1e-5;
            const d = pointOnBezier(c, t + h).sub(pointOnBezier(c, t - h));
            fc.pre(d.length() > 1e-6 * Math.max(1, size(c)));
            const tangent = bezierTangentAt(c, t);
            expect(tangent.clone().normalize().dot(d.normalize())).toBeGreaterThan(1 - 1e-6);
        }), RUNS);
    });
});

/** The point of a NURBS curve at u, by the Cox–de Boor recursion: an oracle independent of the code under test. */
function coxDeBoor(n: NurbsCurveCubic, u: number): Vector3 {
    const k = n.knots;
    const p = 3;
    const basis = (i: number, d: number): number => {
        if (d === 0) {
            const last = u === k[k.length - 1] && k[i] < k[i + 1] && k[i + 1] === k[k.length - 1];
            return (k[i] <= u && u < k[i + 1]) || last ? 1 : 0;
        }
        const a = k[i + d] - k[i] > 0 ? ((u - k[i]) / (k[i + d] - k[i])) * basis(i, d - 1) : 0;
        const b = k[i + d + 1] - k[i + 1] > 0 ? ((k[i + d + 1] - u) / (k[i + d + 1] - k[i + 1])) * basis(i + 1, d - 1) : 0;
        return a + b;
    };
    const sum = new Vector3();
    let w = 0;
    n.controls.forEach((c, i) => {
        const b = basis(i, p) * n.weights[i];
        sum.addScaledVector(c, b);
        w += b;
    });
    return sum.multiplyScalar(1 / w);
}

/** A clamped cubic NURBS curve with 4 to 8 controls, positive weights and interior knots that may repeat. */
const nurbs = fc.integer({ min: 4, max: 8 }).chain((count) => fc.tuple(
    fc.array(point, { minLength: count, maxLength: count }),
    fc.array(fc.double({ min: 0.2, max: 5, noNaN: true }), { minLength: count, maxLength: count }),
    fc.array(fc.integer({ min: 1, max: 9 }), { minLength: count - 4, maxLength: count - 4 }),
)).map(([controls, weights, interior]): NurbsCurveCubic => ({
    degree: 3, controls, weights,
    knots: [0, 0, 0, 0, ...[...interior].sort((a, b) => a - b).map((x) => x / 10), 1, 1, 1, 1],
})).filter((n) => {
    // At most a triple interior knot, so the curve stays continuous.
    const counts = new Map<number, number>();
    for (const x of n.knots.slice(4, -4)) counts.set(x, (counts.get(x) ?? 0) + 1);
    return [...counts.values()].every((c) => c <= 3);
});

describe('NURBS decomposition (Boehm knot insertion)', () => {
    it('gives one rational cubic Bézier per nonempty knot span', () => {
        fc.assert(fc.property(nurbs, (n) => {
            const spans = new Set(n.knots).size - 1;
            expect(decomposeNurbsToRationalBeziers(n)).toHaveLength(spans);
        }), RUNS);
    });

    it('traces the curve the Cox–de Boor recursion evaluates', () => {
        fc.assert(fc.property(nurbs, unitT, (n, s) => {
            const pieces = decomposeNurbsToRationalBeziers(n);
            const breaks = [...new Set(n.knots)];
            const scale = Math.max(1, ...n.controls.map((c) => c.length()));
            pieces.forEach((piece, i) => {
                const u = breaks[i] + s * (breaks[i + 1] - breaks[i]);
                near(pointOnRationalBezier(piece, s), coxDeBoor(n, u), scale, 1e-8);
            });
        }), RUNS);
    });

    it('joins its pieces end to end', () => {
        fc.assert(fc.property(nurbs, (n) => {
            const pieces = decomposeNurbsToRationalBeziers(n);
            const scale = Math.max(1, ...n.controls.map((c) => c.length()));
            for (let i = 1; i < pieces.length; i++) near(pointOnRationalBezier(pieces[i - 1], 1), pointOnRationalBezier(pieces[i], 0), scale, 1e-9);
        }), RUNS);
    });
});

describe('circular arcs', () => {
    it('lie on their circle, in their plane', () => {
        fc.assert(fc.property(arc, unitT, (a, t) => {
            const p = pointOnArc(a, t).sub(a.center);
            expect(Math.abs(p.length() - a.radius)).toBeLessThanOrEqual(1e-9 * Math.max(1, a.radius, a.center.length()));
            expect(Math.abs(p.dot(a.normal))).toBeLessThanOrEqual(1e-9 * Math.max(1, a.radius, a.center.length()));
        }), RUNS);
    });

    it('have length radius × |sweep|, and parameterAtArcLength inverts arcLengthAtParameter', () => {
        fc.assert(fc.property(arc, unitT, (a, t) => {
            expect(arcLength(a)).toBeCloseTo(a.radius * Math.abs(a.sweepAngle), 9);
            expect(parameterAtArcLength(a, arcLengthAtParameter(a, t))).toBeCloseTo(t, 9);
        }), RUNS);
    });

    it('nearestPointOnArc is no farther than any sampled point of the arc', () => {
        fc.assert(fc.property(arc, point, (a, q) => {
            const nearest = nearestPointOnArc(a, q);
            expect(nearest.distance).toBeCloseTo(nearest.point.distanceTo(q), 9);
            const slack = 1e-9 * Math.max(1, a.radius, q.length(), a.center.length());
            for (let i = 0; i <= 32; i++) expect(nearest.distance).toBeLessThanOrEqual(pointOnArc(a, i / 32).distanceTo(q) + slack);
        }), RUNS);
    });

    it('intersectLineArc answers points on both the segment and the arc', () => {
        fc.assert(fc.property(arc, unitT, unitT, point, (a, t, s, far) => {
            // A segment through a point of the arc, in the arc's plane.
            const on = pointOnArc(a, t);
            const dir = squareTo(a.normal, far.clone().sub(a.center));
            // Not nearly tangent: there two crossings merge and the tolerance decides, as it should.
            fc.pre(Math.abs(dir.dot(on.clone().sub(a.center).normalize())) > 0.05);
            const start = on.clone().addScaledVector(dir, -(1 + s) * a.radius);
            const end = on.clone().addScaledVector(dir, (1 + s) * a.radius);
            const hits = intersectLineArc(start, end, a);
            const slack = 1e-7 * Math.max(1, a.radius, a.center.length());
            expect(hits.some((h) => h.point.distanceTo(on) <= slack)).toBe(true);
            for (const h of hits) {
                near(h.point, start.clone().lerp(end, h.tLine), a.radius + a.center.length(), 1e-7);
                near(h.point, pointOnArc(a, h.tArc), a.radius + a.center.length(), 1e-7);
            }
        }), RUNS);
    });

    it('intersectArcArc answers points on both arcs', () => {
        fc.assert(fc.property(arc, fc.double({ min: 0.1, max: 3, noNaN: true }), unitT, (a, ratio, t) => {
            // A second arc in the same plane through a point of the first.
            const on = pointOnArc(a, t);
            // Its center lies 45 degrees off the first circle's radius at that point, so the circles
            // cross there; touching circles are ill-conditioned and left out, as for the line above.
            const radial = on.clone().sub(a.center).normalize();
            const across = radial.clone().add(a.normal.clone().cross(radial)).normalize();
            const center = on.clone().addScaledVector(across, a.radius * ratio);
            const b: ArcCurve = { type: 'arc', center, normal: a.normal, radius: a.radius * ratio, startAngle: 0, sweepAngle: 2 * Math.PI - 1e-9, refAxis: a.refAxis };
            const hits = intersectArcArc(a, b);
            // The shared point is found.
            expect(hits.some((h) => h.point.distanceTo(on) <= 1e-6 * Math.max(1, a.radius, a.center.length()))).toBe(true);
            for (const h of hits) {
                near(h.point, pointOnArc(a, h.tArc1), a.radius + a.center.length(), 1e-6);
                near(h.point, pointOnArc(b, h.tArc2), a.radius + a.center.length(), 1e-6);
            }
        }), RUNS);
    });
});

describe('ellipses', () => {
    const ellipse = fc.tuple(point, direction, direction, fc.double({ min: 0.1, max: 20, noNaN: true }), fc.double({ min: 0.1, max: 20, noNaN: true }), fc.double({ min: -3, max: 3, noNaN: true }))
        .map(([center, n, seed, a, b, skew]): EllipseCurve => {
            const u = squareTo(n, seed);
            const v = n.clone().cross(u).normalize();
            // Conjugate semi-diameters, skewed: still one ellipse.
            return { type: 'ellipse', center, axisU: u.clone().multiplyScalar(a), axisV: v.clone().multiplyScalar(b).addScaledVector(u, skew), startAngle: 0, sweepAngle: 2 * Math.PI } as EllipseCurve;
        });

    it('every point is as far from the two foci together as the major axis is long', () => {
        fc.assert(fc.property(ellipse, unitT, (e, t) => {
            const foci = ellipseFoci(e);
            fc.pre(foci !== null);
            const { a } = ellipsePrincipalForm(e);
            const p = pointOnEllipse(e, t);
            expect(p.distanceTo(foci![0]) + p.distanceTo(foci![1])).toBeCloseTo(2 * a, 7);
        }), RUNS);
    });

    it('the principal form has a ≥ b, square semi-axes of those lengths', () => {
        fc.assert(fc.property(ellipse, (e) => {
            const f = ellipsePrincipalForm(e);
            expect(f.a).toBeGreaterThanOrEqual(f.b - 1e-12);
            expect(f.major.length()).toBeCloseTo(f.a, 9);
            expect(f.minor.length()).toBeCloseTo(f.b, 9);
            expect(Math.abs(f.major.dot(f.minor))).toBeLessThanOrEqual(1e-9 * f.a * f.a);
        }), RUNS);
    });

    it('ellipseFromArc traces the same points as the arc', () => {
        fc.assert(fc.property(arc, unitT, (a, t) => {
            near(pointOnEllipse(ellipseFromArc(a), t), pointOnArc(a, t), a.radius + a.center.length());
        }), RUNS);
    });
});
