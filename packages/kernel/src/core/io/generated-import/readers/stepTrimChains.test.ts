/**
 * `invertOn` at a pole: a cone's apex is one point for every `u`, so an
 * inversion started there must turn `u` to the meridian the point is on
 * before stepping along `v`. `offSurface` on an edge that strays from its
 * face in its last knot span alone (ABC 00067529).
 */
import { describe, expect, it } from 'vitest';
import { nurbsCurvePoint, nurbsSurfacePoint, type ImportNurbsCurve } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { arcNet, arcOf } from './stepSurface';
import { invertOn, offSurface } from './stepTrimChains';
import { STEP_OFF_SURFACE_PROBES } from '../../../math/tolerances/io';

/** A cone turned a whole turn about z: `v = 0` its apex (0, 0, 1), `v = 1` its rim of radius 1 at z = 0. */
function cone(): ImportNurbsSurface {
    const net = arcNet(arcOf(0, 2 * Math.PI));
    const controls: Vec3[] = [], weights: number[] = [];
    for (let i = 0; i < net.pts.length; i++) {
        const [cx, cy] = net.pts[i];
        controls.push([0, 0, 1], [cx, cy, 0]);
        weights.push(net.weights[i], net.weights[i]);
    }
    return { degreeU: 2, degreeV: 1, countU: net.pts.length, countV: 2, controls, weights, knotsU: net.knots, knotsV: [0, 0, 1, 1] };
}

describe('invertOn at a pole', () => {
    it.each([0.5, 0.6, 0.9])('finds a point beside the apex from the apex on another meridian (%s of a turn round)', (turn) => {
        const s = cone();
        const [u0, u1] = [s.knotsU[0], s.knotsU[s.knotsU.length - 1]];
        const p = nurbsSurfacePoint(s, u0 + (u1 - u0) * turn, 0.02);
        for (const closed of [true, false]) {
            const r = invertOn(s, p, [u0, 0], [closed, false]);
            expect(r.d).toBeLessThan(1e-9);
            expect(r.uv[1]).toBeCloseTo(0.02, 9);
        }
    });
});

describe('offSurface', () => {
    it('measures an edge in each of its knot spans, not at the probes alone', () => {
        // The plane z = 0 over the unit square; a cubic edge across it at y = ½, its end lifted δ: only its last span (0.99 to 1) leaves the plane.
        const plane: ImportNurbsSurface = {
            degreeU: 1, degreeV: 1, countU: 2, countV: 2, controls: [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0]], weights: [1, 1, 1, 1], knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
        };
        const delta = 1e-3, xs = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 0.995, 1];
        const edge: ImportNurbsCurve = { degree: 3, knots: [0, 0, 0, 0, 0.25, 0.5, 0.75, 0.99, 1, 1, 1, 1], controls: xs.map((x, i) => [x, 0.5, i === xs.length - 1 ? delta : 0]), weights: xs.map(() => 1) };
        const c = { domain: [0, 1], pointAt: (t: number) => nurbsCurvePoint(edge, t), nurbs: edge };
        // At the probes the edge is on the plane; the middle of its last span is δ/8 off it.
        for (const f of STEP_OFF_SURFACE_PROBES) expect(Math.abs(c.pointAt(f)[2])).toBe(0);
        expect(offSurface(plane, c, 1, 0)).toBeCloseTo(delta / 8, 12);
        // Past the cap a point is not counted (the trim refuses it where it is made).
        expect(offSurface(plane, c, delta / 10, 0)).toBe(0);
    });
});

describe('invertOn past a side of the surface', () => {
    // A flat sheet whose two directions run nearly together.
    const sheet: ImportNurbsSurface = {
        degreeU: 1, degreeV: 1, countU: 2, countV: 2, weights: [1, 1, 1, 1], knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
        controls: [[0, 0, 0], [0.99, 0.1, 0], [1, 0, 0], [1.99, 0.1, 0]],
    };

    it('finds the nearest point of the side, not where a whole step cut at it stops (ABC 0007 00072779)', () => {
        // 0.01 straight out from the middle of the side v = 1, then of v = 0.
        for (const [p, v] of [[[1.49, 0.11, 0], 1], [[0.5, -0.01, 0], 0]] as [Vec3, number][]) {
            for (const start of [undefined, [0.9, 0.5], [0.1, v]] as ([number, number] | undefined)[]) {
                const r = invertOn(sheet, p, start);
                expect(r.uv[0]).toBeCloseTo(0.5, 9);
                expect(r.uv[1]).toBe(v);
                expect(r.d).toBeCloseTo(0.01, 9);
            }
        }
    });
});
