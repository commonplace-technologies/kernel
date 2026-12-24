/**
 * Where the STL fit puts a corner (`stlBrep.placeCorner`): on all its
 * surfaces where they cross near the file's corner, and near the file's
 * corner where two of them meet at a tangent and cross far along the
 * contact.
 */
import { describe, expect, it } from 'vitest';
import { placeCorner } from './stlBrep';
import { dist, type V3 } from './stlMath';
import { signedDistance, type FitSurface } from './stlSurface';

const tol = 1e-4;
const p0: V3 = [0, 0, 0];
const floor: FitSurface = { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] };
const end: FitSurface = { type: 'plane', origin: [0, 0, 0], normal: [1, 0, 0] };

describe('placeCorner', () => {
    it('keeps a corner near the file where a fillet runs into a floor', () => {
        // A unit cylinder along x resting on the floor, fitted a hair low and to one side: it crosses the floor
        // at a shallow angle a few thousandths from the file's corner, which lies within the tolerance of both already.
        const roll: FitSurface = { type: 'cylinder', origin: [0, 0.003, 1 - tol / 4], axis: [1, 0, 0], radius: 1 };
        const p = placeCorner([floor, roll, end], p0, tol)!;
        expect(dist(p, p0)).toBeLessThanOrEqual(tol);
        for (const s of [floor, roll, end]) expect(Math.abs(signedDistance(s, p))).toBeLessThanOrEqual(tol / 2);
    });

    it('keeps a corner near the file where three planes meet at a shallow angle', () => {
        const tilt = 0.003;
        const wall: FitSurface = { type: 'plane', origin: [0, 0, tol / 3], normal: [0, Math.sin(tilt), Math.cos(tilt)] };
        const p = placeCorner([floor, wall, end], p0, tol)!;
        expect(dist(p, p0)).toBeLessThanOrEqual(tol);
    });

    it('keeps a corner near the file where two walls meet at a shallow angle on either side of it', () => {
        // Two walls a degree and a half apart, the file's corner within the tolerance of each, on opposite sides:
        // they cross tens of tolerances away, and a point within half the tolerance of both lies a step from the file's.
        const tilt = 0.0273;
        const a: FitSurface = { type: 'plane', origin: [0, 0.326 * tol, 0], normal: [0, 1, 0] };
        const nb: V3 = [0, Math.cos(tilt), Math.sin(tilt)];
        const b: FitSurface = { type: 'plane', origin: [0, -0.668 * tol * nb[1], -0.668 * tol * nb[2]], normal: nb };
        const p = placeCorner([a, b, end], p0, tol)!;
        expect(dist(p, p0)).toBeLessThanOrEqual(tol);
        for (const s of [a, b, end]) expect(Math.abs(signedDistance(s, p))).toBeLessThanOrEqual(tol / 2);
    });

    it('puts a corner where its surfaces cross when that is near the file', () => {
        const side: FitSurface = { type: 'plane', origin: [0, 3e-5, 0], normal: [0, 1, 0] };
        const p = placeCorner([floor, side, end], p0, tol)!;
        expect(p[1]).toBeCloseTo(3e-5, 9);
        for (const s of [floor, side, end]) expect(Math.abs(signedDistance(s, p))).toBeLessThan(1e-9);
    });

    it('refuses a corner its surfaces do not come near', () => {
        const away: FitSurface = { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] };
        const lifted: FitSurface = { type: 'plane', origin: [0, 0, 1], normal: [0, 0, 1] };
        expect(placeCorner([away, lifted, end], p0, tol)).toBeNull();
    });
});
