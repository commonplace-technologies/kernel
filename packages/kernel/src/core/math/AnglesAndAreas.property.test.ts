/**
 * Properties of the angle, area and Bernstein-polynomial helpers: signed
 * angles about an axis, angle wrapping, the shoelace formula and
 * Newell's method for polygon normals, and Bernstein evaluation by de
 * Casteljau's algorithm.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { signedAngleAboutAxis, wrapAngleDelta } from './AxisAngle';
import { evalBernstein } from './BernsteinEval';
import { Vector3 } from './linear';
import { newellVector, shoelaceArea } from './PlanarPolygon';

const RUNS = { numRuns: 300 };
const coord = fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true });
const vec = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vector3(x, y, z));
const angle = fc.double({ min: -Math.PI + 1e-6, max: Math.PI - 1e-6, noNaN: true });
const xy = fc.tuple(coord, coord).map(([x, y]) => ({ x, y }));
const polygon = fc.array(xy, { minLength: 3, maxLength: 12 });

describe('signedAngleAboutAxis', () => {
    it('reads back the angle a point was turned through about the axis', () => {
        fc.assert(fc.property(vec, vec, vec, angle, (center, axis, offset, theta) => {
            fc.pre(axis.length() > 1e-3);
            const n = axis.clone().normalize();
            const radial = offset.clone().addScaledVector(n, -offset.dot(n));
            fc.pre(radial.length() > 1e-3);
            const from = center.clone().add(offset);
            const to = center.clone().add(offset.clone().applyAxisAngle(n, theta));
            expect(signedAngleAboutAxis(center, axis, from, to)).toBeCloseTo(theta, 7);
        }), RUNS);
    });

    it('is antisymmetric in from and to, and in the axis', () => {
        fc.assert(fc.property(vec, vec, vec, vec, (center, axis, from, to) => {
            const a = signedAngleAboutAxis(center, axis, from, to);
            fc.pre(Math.abs(Math.abs(a) - Math.PI) > 1e-6);
            expect(signedAngleAboutAxis(center, axis, to, from)).toBeCloseTo(-a, 9);
            expect(signedAngleAboutAxis(center, axis.clone().negate(), from, to)).toBeCloseTo(-a, 9);
        }), RUNS);
    });
});

describe('wrapAngleDelta', () => {
    it('lands in (−π, π] and differs from its input by a whole number of turns', () => {
        fc.assert(fc.property(fc.double({ min: -1e4, max: 1e4, noNaN: true }), (d) => {
            const w = wrapAngleDelta(d);
            expect(w).toBeGreaterThan(-Math.PI);
            expect(w).toBeLessThanOrEqual(Math.PI);
            const turns = (d - w) / (2 * Math.PI);
            expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-9 * Math.max(1, Math.abs(d)));
        }), RUNS);
    });
});

describe('polygon area and normal', () => {
    it('the shoelace area changes sign when the ring reverses and is unchanged by translation', () => {
        fc.assert(fc.property(polygon, xy, (ring, shift) => {
            const a = shoelaceArea(ring);
            const scale = ring.reduce((m, p) => Math.max(m, Math.abs(p.x), Math.abs(p.y)), 1) ** 2;
            expect(shoelaceArea([...ring].reverse())).toBeCloseTo(-a, 9);
            expect(Math.abs(shoelaceArea(ring.map((p) => ({ x: p.x + shift.x, y: p.y + shift.y }))) - a)).toBeLessThanOrEqual(1e-9 * scale * ring.length * 4);
        }), RUNS);
    });

    it("Newell's vector of a planar ring is twice its area along the plane's normal", () => {
        fc.assert(fc.property(polygon, vec, vec, vec, (ring, origin, p, q) => {
            const u = p.clone();
            fc.pre(u.length() > 1e-2);
            u.normalize();
            const v = q.clone().addScaledVector(u, -q.dot(u));
            fc.pre(v.length() > 1e-2);
            v.normalize();
            const points = ring.map((r) => origin.clone().addScaledVector(u, r.x).addScaledVector(v, r.y));
            const newell = newellVector(points);
            const normal = u.clone().cross(v);
            const want = normal.multiplyScalar(2 * shoelaceArea(ring));
            const scale = ring.reduce((m, r) => Math.max(m, Math.abs(r.x), Math.abs(r.y)), 1) * Math.max(1, origin.length()) * ring.length;
            expect(newell.distanceTo(want)).toBeLessThanOrEqual(1e-9 * scale * scale);
        }), RUNS);
    });
});

describe('Bernstein polynomials', () => {
    const coefficients = fc.array(fc.double({ min: -100, max: 100, noNaN: true }), { minLength: 1, maxLength: 8 });
    const s = fc.double({ min: 0, max: 1, noNaN: true });
    const binomial = (n: number, k: number): number => (k === 0 ? 1 : (binomial(n, k - 1) * (n - k + 1)) / k);

    it('equal the explicit sum of c_i · C(n, i) · s^i · (1 − s)^(n − i)', () => {
        fc.assert(fc.property(coefficients, s, (c, t) => {
            const n = c.length - 1;
            const sum = c.reduce((acc, ci, i) => acc + ci * binomial(n, i) * t ** i * (1 - t) ** (n - i), 0);
            expect(evalBernstein(c, t)).toBeCloseTo(sum, 9);
        }), RUNS);
    });

    it('interpolate the end coefficients and keep every value within the coefficients (convex hull)', () => {
        fc.assert(fc.property(coefficients, s, (c, t) => {
            expect(evalBernstein(c, 0)).toBeCloseTo(c[0], 12);
            expect(evalBernstein(c, 1)).toBeCloseTo(c[c.length - 1], 12);
            const v = evalBernstein(c, t);
            expect(v).toBeGreaterThanOrEqual(Math.min(...c) - 1e-12 * 100);
            expect(v).toBeLessThanOrEqual(Math.max(...c) + 1e-12 * 100);
        }), RUNS);
    });

    it('reproduce linear functions: coefficients i / n give s', () => {
        fc.assert(fc.property(fc.integer({ min: 1, max: 7 }), s, (n, t) => {
            const c = Array.from({ length: n + 1 }, (_, i) => i / n);
            expect(evalBernstein(c, t)).toBeCloseTo(t, 12);
        }), RUNS);
    });
});
