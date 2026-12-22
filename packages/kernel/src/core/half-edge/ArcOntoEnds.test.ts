import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { arcOntoVertices, ellipseOntoVertices } from './ArcOntoEnds';
import { pointOnEllipse } from '../math/EllipseMath';

const quarter = (r: number): ArcCurve => ({
    type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
    radius: r, startAngle: 0, sweepAngle: Math.PI / 2,
});

describe('an imprinted arc put on vertices a hair off its circle', () => {
    for (const k of [1, 1e-3, 100]) {
        it(`scale ${k}: vertices off across the circle and unequally far from its center (ABC 00064576)`, () => {
            const arc = quarter(k);
            const a = new Vector3(k * (1 + 3e-11), 0, 0), b = new Vector3(0, k * (1 - 2e-11), 0);
            const out = arcOntoVertices(arc, b, a);
            expect(pointOnArc(out, 0).distanceTo(a) / k).toBeLessThan(1e-14);
            expect(pointOnArc(out, 1).distanceTo(b) / k).toBeLessThan(1e-14);
            expect(Math.abs(out.sweepAngle - Math.PI / 2)).toBeLessThan(1e-9);
        });
        it(`scale ${k}: vertices on the circle off its ends by a hair of angle`, () => {
            const arc = quarter(k);
            const a = new Vector3(k * Math.cos(1e-8), k * Math.sin(1e-8), 0), b = new Vector3(0, k, 0);
            const out = arcOntoVertices(arc, a, b);
            expect(Math.abs(out.radius - k) / k).toBeLessThan(1e-14);
            expect(pointOnArc(out, 0).distanceTo(a) / k).toBeLessThan(1e-14);
        });
        it(`scale ${k}: a vertex far off the circle leaves the arc as it was`, () => {
            const arc = quarter(k);
            expect(arcOntoVertices(arc, new Vector3(1.001 * k, 0, 0), new Vector3(0, k, 0))).toBe(arc);
        });
    }
});

describe('an imprinted arc whose end turns along its circle within the imprint band', () => {
    // ABC 0007-72586: a crossing at a patch's corner on the circle solved
    // 5.5e-5 rad short of the corner, 6.2e-8 along a circle of radius 1.1e-3.
    for (const k of [1, 1e-3, 100]) {
        const off = 5.5e-5;
        const b = new Vector3(0, k, 0);
        it(`scale ${k}: turned onto a vertex on the circle within the reach`, () => {
            const a = new Vector3(k * Math.cos(off), k * Math.sin(off), 0);
            const out = arcOntoVertices(quarter(k), a, b, 1e-4 * k);
            expect(pointOnArc(out, 0).distanceTo(a) / k).toBeLessThan(1e-14);
            expect(pointOnArc(out, 1).distanceTo(b) / k).toBeLessThan(1e-14);
            expect(Math.abs(out.radius - k) / k).toBeLessThan(1e-14);
        });
        it(`scale ${k}: left alone past the reach, or with no reach`, () => {
            const a = new Vector3(k * Math.cos(off), k * Math.sin(off), 0);
            expect(arcOntoVertices(quarter(k), a, b, 1e-5 * k)).toEqual(quarter(k));
            expect(arcOntoVertices(quarter(k), a, b)).toEqual(quarter(k));
        });
        it(`scale ${k}: left alone where the vertex is off the circle across it`, () => {
            const a = new Vector3(k * (1 + 1e-5) * Math.cos(off), k * (1 + 1e-5) * Math.sin(off), 0);
            expect(arcOntoVertices(quarter(k), a, b, 1e-4 * k)).toEqual(quarter(k));
        });
    }
});

describe('an imprinted arc put on vertices a hair off its plane', () => {
    // ABC 00068452 cut 3: an arc imprinted on a cutter wall between a
    // vertex on its plane and one 6.3e-10 off it (a radius of 3.5e-2).
    for (const k of [1, 1e-3, 100]) {
        it(`scale ${k}: the plane tilts about the chord's square to hold both ends`, () => {
            const a = new Vector3(k, 0, 2e-8 * k), b = new Vector3(0, k, 0);
            const out = arcOntoVertices(quarter(k), a, b);
            expect(pointOnArc(out, 0).distanceTo(a) / k).toBeLessThan(1e-14);
            expect(pointOnArc(out, 1).distanceTo(b) / k).toBeLessThan(1e-14);
            expect(out.normal.angleTo(new Vector3(0, 0, 1))).toBeLessThan(1e-7);
            expect(Math.abs(out.refAxis.dot(out.normal))).toBeLessThan(1e-15);
        });
        it(`scale ${k}: both ends lifted alike moves the plane, not its tilt`, () => {
            const a = new Vector3(k, 0, 3e-9 * k), b = new Vector3(0, k, 3e-9 * k);
            const out = arcOntoVertices(quarter(k), a, b);
            expect(pointOnArc(out, 0).distanceTo(a) / k).toBeLessThan(1e-14);
            expect(pointOnArc(out, 1).distanceTo(b) / k).toBeLessThan(1e-14);
        });
        it(`scale ${k}: an end far off the plane does not tilt it`, () => {
            const out = arcOntoVertices(quarter(k), new Vector3(k, 0, 1e-3 * k), new Vector3(0, k, 0));
            expect(out.normal.equals(new Vector3(0, 0, 1))).toBe(true);
        });
    }
});

describe('an imprinted ellipse turned along itself onto its vertices', () => {
    it('a nearly flat ellipse is not turned past its own ends (ABC 00060088)', () => {
        // 5e5 across and 1e-2 thin, a sweep of 1.2e-9 rad: a straight seam about 5e-4 long.
        const e: EllipseCurve = {
            type: 'ellipse', center: new Vector3(), axisU: new Vector3(5e5, 0, 0), axisV: new Vector3(0, 1e-2, 0),
            startAngle: -0.9683416945823387, sweepAngle: 1.19876954631675e-9,
        };
        const a = pointOnEllipse(e, 0), end = pointOnEllipse(e, 1);
        // The far vertex 1e-10 off the end, across the curve.
        const b = end.clone().add(new Vector3(0, 1e-10, 0));
        const out = ellipseOntoVertices(e, a, b);
        expect(Math.sign(out.sweepAngle)).toBe(1);
        expect(pointOnEllipse(out, 0).distanceTo(a)).toBeLessThan(1e-12);
        expect(pointOnEllipse(out, 1).distanceTo(end)).toBeLessThan(1e-9);
    });

    it('an end clipped short of a vertex on the curve is turned onto it (fuzz hunt 2af00a2824)', () => {
        // The box wall's section of a cylinder of radius 0.25 along y, ending 1.8e-8 rad short of the box corner.
        const e: EllipseCurve = {
            type: 'ellipse', center: new Vector3(0.5, 0, 0), axisU: new Vector3(0, 0, 0.25),
            axisV: new Vector3(0.25, -0.4330127018922193, 0), startAngle: 4.712388998634811, sweepAngle: 1.570796308544776,
        };
        const corner = new Vector3(0.25, 0.4330127018922193, 0), top = new Vector3(0.5, 0, 0.25);
        const out = ellipseOntoVertices(e, corner, top, 1e-8);
        expect(pointOnEllipse(out, 0).distanceTo(corner)).toBeLessThan(1e-12);
        expect(pointOnEllipse(out, 1).distanceTo(top)).toBeLessThan(1e-12);
    });
    it('an end clipped a band past a vertex where the ellipse runs slowest is turned onto it (fuzz hunt b5f862225b)', () => {
        // Two crossed cylinders of radius 0.5 meet along this ellipse; at its
        // top end it runs at the minor radius, 0.5, against a major radius of
        // 0.71. A plane 2.5e-6 across the end clipped it a band (1.66e-6)
        // past the vertex the cut put there, on the curve: a turn of 3.3e-6
        // rad, which the major radius read as farther than the band.
        const e: EllipseCurve = {
            type: 'ellipse', center: new Vector3(1, 1, 0), axisU: new Vector3(0.5, 0, 0), axisV: new Vector3(0, 0.5, 0.5),
            startAngle: 0, sweepAngle: 1.5707946434196869,
        };
        const start = new Vector3(1.5, 1, 0);
        const cut = new Vector3(1.0000025, 1.4999999999937499, 0.49999999999375);
        const out = ellipseOntoVertices(e, start, cut, 1.6583123951777001e-6);
        expect(pointOnEllipse(out, 0).distanceTo(start)).toBeLessThan(1e-12);
        expect(pointOnEllipse(out, 1).distanceTo(cut)).toBeLessThan(1e-12);
    });
});
