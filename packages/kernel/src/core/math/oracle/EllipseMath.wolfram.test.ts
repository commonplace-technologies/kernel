/**
 * ADR-107's ellipse math against an independent reference: Wolfram
 * Language at 40 to 60 digits (`scripts/wolfram-oracle/ellipse.wl`),
 * rounded to doubles in `ellipse.wolfram.json`. The reference never comes
 * from the code under test: lengths are the arc-length integral, the
 * principal axes are the singular values of `[U V]`, the box is every
 * stationary point of each coordinate, the centroid is the sector's own
 * area integral, and the nearest points, plane crossings and tangent
 * points are the real roots of the tan-half-angle polynomials.
 *
 * Inputs are dyadic rationals, so the doubles built here are the numbers
 * Wolfram was given; the full turn is the double `2 * Math.PI`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../linear';
import type { EllipseCurve } from '../../half-edge/EdgeCurve';
import {
    ellipseBoundingBox,
    ellipseFoci,
    ellipseLength,
    ellipsePrincipalForm,
    ellipseSectorArea,
    ellipseSectorCentroid,
    ellipseTangentPointsFrom,
    intersectPlaneEllipse,
    nearestPointOnEllipse,
    pointOnEllipse,
} from '../EllipseMath';
import fixture from './ellipse.wolfram.json';

const v = (p: number[]) => new Vector3(p[0], p[1], p[2]);

function curveOf(c: (typeof fixture.cases)[number]): EllipseCurve {
    return { type: 'ellipse', center: v(c.center), axisU: v(c.axisU), axisV: v(c.axisV), startAngle: c.startAngle, sweepAngle: c.sweepAngle };
}

/** The case's length scale: its center's distance from the origin plus its major radius. */
const scaleOf = (c: (typeof fixture.cases)[number]) => v(c.center).length() + c.a;

describe.each(fixture.cases)('ellipse against Wolfram: $name', (c) => {
    const e = curveOf(c);
    const L = scaleOf(c);
    /** Rounding of the inputs and the evaluation: a few ulps of the scale. */
    const ulps = (n: number) => n * Number.EPSILON * L;

    it('length, whole and between two parameters, to ELLIPSE_LENGTH_REL (2^-40)', () => {
        expect(Math.abs(ellipseLength(e) - c.length) / c.length).toBeLessThan(2 ** -40);
        for (const s of c.lengths) {
            expect(Math.abs(ellipseLength(e, s.t0, s.t1) - s.length) / s.length).toBeLessThan(2 ** -40);
        }
    });

    it('principal semi-axes and foci', () => {
        const pf = ellipsePrincipalForm(e);
        expect(Math.abs(pf.a - c.a)).toBeLessThanOrEqual(ulps(8));
        expect(Math.abs(pf.b - c.b)).toBeLessThanOrEqual(ulps(8));
        // The major axis is fixed up to sign; a near-round ellipse's only to its conditioning.
        const conditioning = c.a / Math.max(c.a - c.b, Number.MIN_VALUE);
        const major = v(c.major);
        const d = Math.min(pf.major.distanceTo(major), pf.major.clone().negate().distanceTo(major));
        expect(d).toBeLessThanOrEqual(ulps(8) * conditioning);
        const foci = ellipseFoci(e);
        if (c.foci === null) {
            expect(foci).toBeNull();
            return;
        }
        expect(foci).not.toBeNull();
        const [f0, f1] = c.foci.map(v);
        const [g0, g1] = foci!;
        const err = Math.min(Math.max(g0.distanceTo(f0), g1.distanceTo(f1)), Math.max(g0.distanceTo(f1), g1.distanceTo(f0)));
        // √(a² − b²) loses digits as b → a: a relative error ε in a² − b² is ε·a²/(2c) in the focal distance.
        const focal = f0.distanceTo(f1) / 2;
        expect(err).toBeLessThanOrEqual(ulps(8) * Math.max(1, c.a / Math.max(focal, Number.MIN_VALUE)) * conditioning);
    });

    it('bounding box', () => {
        const box = ellipseBoundingBox(e);
        for (let i = 0; i < 3; i++) {
            expect(Math.abs(box.min.getComponent(i) - c.bboxMin[i])).toBeLessThanOrEqual(ulps(8));
            expect(Math.abs(box.max.getComponent(i) - c.bboxMax[i])).toBeLessThanOrEqual(ulps(8));
        }
    });

    it('sector area and centroid', () => {
        expect(Math.abs(ellipseSectorArea(e) - c.sectorArea) / c.sectorArea).toBeLessThanOrEqual(8 * Number.EPSILON);
        expect(ellipseSectorCentroid(e).distanceTo(v(c.sectorCentroid))).toBeLessThanOrEqual(ulps(16));
    });

    it.each(c.nearest.map((n, i) => ({ ...n, i })))('nearest point to query $i', (n) => {
        const r = nearestPointOnEllipse(e, v(n.query));
        // The distance is well conditioned (stationary in the foot point); the foot point is not near a center of curvature.
        expect(Math.abs(r.distance - n.distance)).toBeLessThanOrEqual(ulps(64));
        expect(r.point.distanceTo(v(n.point))).toBeLessThanOrEqual(ulps(64));
    });

    it.each(c.planeCrossings.map((p, i) => ({ ...p, i })))('plane crossings, plane $i', (p) => {
        const got = intersectPlaneEllipse(e, v(p.normal), p.d, 0);
        expect(got).not.toBe('in-plane');
        const ts = (got as number[]).slice().sort((x, y) => x - y);
        expect(ts).toHaveLength(p.t.length);
        // Compared as points: a parameter is not a length.
        ts.forEach((t, k) => expect(pointOnEllipse(e, t).distanceTo(pointOnEllipse(e, p.t[k]))).toBeLessThanOrEqual(ulps(64)));
    });

    it('tangent points from a point outside', () => {
        const ts = ellipseTangentPointsFrom(e, v(c.tangentPoints.from)).slice().sort((x, y) => x - y);
        expect(ts).toHaveLength(c.tangentPoints.t.length);
        ts.forEach((t, k) => expect(pointOnEllipse(e, t).distanceTo(pointOnEllipse(e, c.tangentPoints.t[k]))).toBeLessThanOrEqual(ulps(64)));
    });
});

