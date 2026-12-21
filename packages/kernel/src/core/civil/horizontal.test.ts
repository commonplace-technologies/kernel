import { describe, expect, it } from 'vitest';
import { alignmentFromDesign, CivilRefusal, makeParent, makeSegment, type HorizontalSegment } from './index.testutil';

const close = (a: number, b: number, tol = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(tol);

describe('parent curves', () => {
    // The point from the Taylor series of the Fresnel integrals (12 terms);
    // IfcOpenShell 0.9 gives (49.92193137, 2.081009587), 1.2e-7 m short.
    it('clothoid A = 100 at s = 50: θ 0.125, point (49.92193149366025, 2.0810093401773635)', () => {
        const c = makeParent({ kind: 'clothoid', clothoidConstant: 100 }, 50);
        close(c.heading(50), 0.125, 1e-15);
        const [x, y] = c.point(50);
        close(x, 49.92193149366025, 1e-13);
        close(y, 2.0810093401773635, 1e-13);
        close(c.curvature(50), 50 / 1e4, 1e-15);
    });
    it('polynomial spirals: θ(50) for quadratic 80, cubic 70, septic 60 terms (IfcOpenShell 0.9)', () => {
        close(makeParent({ kind: 'polynomialSpiral', terms: [null, null, 80] }, 50).heading(50), 0.0813802, 1e-7);
        close(makeParent({ kind: 'polynomialSpiral', terms: [null, null, null, 70] }, 50).heading(50), 0.065077, 1e-6);
        close(makeParent({ kind: 'polynomialSpiral', terms: [null, null, null, null, null, null, null, 60] }, 50).heading(50), 0.02907, 1e-5);
    });
    it('a negative term turns right', () => {
        const c = makeParent({ kind: 'clothoid', clothoidConstant: -100 }, 50);
        expect(c.point(50)[1]).toBeLessThan(0);
        close(c.heading(50), -0.125, 1e-15);
    });
    it('cosine spiral: θ = s/A0 + L/(π·A1)·sin(π s/L)', () => {
        const L = 80, c = makeParent({ kind: 'cosineSpiral', constantTerm: 400, cosineTerm: 900 }, L);
        for (const s of [0, 13, 40, 80]) close(c.heading(s), s / 400 + (L / (Math.PI * 900)) * Math.sin((Math.PI * s) / L), 1e-15);
    });
    it('polynomial curve y = x³/600: arc length and point agree', () => {
        const c = makeParent({ kind: 'polynomialCurve', coefficientsX: [0, 1], coefficientsY: [0, 0, 0, 1 / 600] }, 10);
        const u = 10, s = c.lengthAtParameter(u);
        close(c.parameterAtLength(s), u, 1e-12);
        const [x, y] = c.point(s);
        close(x, 10, 1e-12);
        close(y, 1000 / 600, 1e-12);
    });
});

describe('curve segments', () => {
    it('a circle cut by parameter value (an angle) runs that angle; negative runs clockwise', () => {
        const seg = makeSegment({ placement: { location: [0, 0], direction: 0 }, segmentStart: { kind: 'length', length: 0 }, segmentLength: { kind: 'parameter', parameter: -1 / 3 }, parentCurve: { kind: 'circle', radius: 300 } });
        close(seg.length, 100, 1e-12);
        const end = seg.at(100);
        close(end.point[0], 300 * Math.sin(1 / 3), 1e-12);
        close(end.point[1], -300 * (1 - Math.cos(1 / 3)), 1e-12);
        close(end.headingDegrees, -60 / Math.PI, 1e-12);
        close(end.curvature, -1 / 300, 1e-15);
    });
    it('a line cut by parameter value counts its vector magnitude', () => {
        const seg = makeSegment({ placement: { location: [5, 5], direction: Math.PI / 2 }, segmentStart: { kind: 'parameter', parameter: 0 }, segmentLength: { kind: 'parameter', parameter: 4 }, parentCurve: { kind: 'line', point: [0, 0], direction: [2.5, 0] } });
        close(seg.length, 10, 1e-15);
        close(seg.at(10).point[1], 15, 1e-12);
    });
});

/** Tangent, circular arc, tangent: a 90° left turn on R = 100 between two 50 m straights. */
const turn: HorizontalSegment[] = [
    { kind: 'LINE', start: [0, 0], startDirection: 0, length: 50 },
    { kind: 'CIRCULARARC', start: [50, 0], startDirection: 0, startRadius: 100, endRadius: 100, length: (Math.PI / 2) * 100 },
    { kind: 'LINE', start: [150, 100], startDirection: Math.PI / 2, length: 50 },
];

describe('alignments', () => {
    it('evaluates across segments and has no gaps', () => {
        const a = alignmentFromDesign({ horizontal: turn });
        expect(a.gaps).toEqual([]);
        close(a.length, 100 + 50 * Math.PI, 1e-12);
        const mid = a.at(50 + 25 * Math.PI);
        close(mid.point[0], 50 + 100 * Math.SQRT1_2, 1e-9);
        close(mid.point[1], 100 - 100 * Math.SQRT1_2, 1e-9);
        close(mid.curvature, 0.01, 1e-15);
        const end = a.at(a.length).point;
        close(end[0], 150, 1e-9);
        close(end[1], 150, 1e-9);
    });
    it('reports a gap rather than closing it', () => {
        const a = alignmentFromDesign({ horizontal: [turn[0], { ...turn[1], start: [50, 0.01] }] });
        expect(a.gaps.length).toBe(1);
        close(a.gaps[0].distance, 0.01, 1e-12);
    });
    it('stations with an equation, and back', () => {
        const a = alignmentFromDesign({ horizontal: turn, startStation: 1000, stationEquations: [{ distanceAlong: 100, station: 1050 }] });
        close(a.stationAt(40), 1040, 1e-12);
        close(a.stationAt(120), 1070, 1e-12);
        // 1060 is reached twice: at 60 (before the equation) and at 110 (after it).
        expect(a.distancesAt(1060).map((d) => Math.round(d * 1e9) / 1e9)).toEqual([60, 110]);
    });
    it('locates a point: distance along, offset left +, station', () => {
        const a = alignmentFromDesign({ horizontal: turn, startStation: 1000 });
        const [h] = a.locate([20, 3]);
        close(h.distanceAlong, 20, 1e-9);
        close(h.offset, 3, 1e-9);
        close(h.station, 1020, 1e-9);
        // Inside the curve, toward its center (50, 100): left of travel.
        const q: [number, number] = [50 + 90 * Math.SQRT1_2, 100 - 90 * Math.SQRT1_2];
        const [c] = a.locate(q);
        close(c.distanceAlong, 50 + 25 * Math.PI, 1e-9);
        close(c.offset, 10, 1e-9);
        // Right of the last straight.
        const [e] = a.locate([160, 130]);
        close(e.distanceAlong, 50 + 50 * Math.PI + 30, 1e-9);
        close(e.offset, -10, 1e-9);
    });
    it('a point past the start gives the start, marked beyond', () => {
        const a = alignmentFromDesign({ horizontal: turn });
        const [h] = a.locate([-5, 2]);
        expect(h.beyond).toBe('start');
        close(h.distanceAlong, 0, 1e-15);
        close(h.offset, 2, 1e-12);
    });
    it('a point at the center of an arc is level with all of it: every foot is returned', () => {
        const a = alignmentFromDesign({ horizontal: [turn[1]] });
        const hits = a.locate([50, 100]);
        expect(hits.length).toBeGreaterThan(0);
        for (const h of hits) close(h.offset, 100, 1e-9);
    });
    it('refuses with codes', () => {
        const a = alignmentFromDesign({ horizontal: turn });
        expect(() => a.at(1e6)).toThrow(CivilRefusal);
        try { a.at(-1); } catch (e) { expect((e as CivilRefusal).code).toBe('outside'); }
        try { alignmentFromDesign({ horizontal: [{ ...turn[0], length: Number.NaN }] }); } catch (e) { expect((e as CivilRefusal).code).toBe('bad-input'); expect((e as CivilRefusal).segmentIndex).toBe(0); }
        try { alignmentFromDesign({ horizontal: [{ ...turn[0], kind: 'SPIRAL' as never }] }); } catch (e) { expect((e as CivilRefusal).code).toBe('unknown-kind'); }
    });
    it('every kind from straight to R 300 and back ends where its reverse starts', () => {
        for (const kind of ['CLOTHOID', 'CUBIC', 'HELMERTCURVE', 'BLOSSCURVE', 'COSINECURVE', 'SINECURVE', 'VIENNESEBEND'] as const) {
            const a = alignmentFromDesign({ horizontal: [{ kind, start: [0, 0], startDirection: 0, startRadius: 0, endRadius: 300, length: 80 }] });
            const end = a.at(80);
            close(end.curvature, 1 / 300, kind === 'CUBIC' ? 1e-4 : 1e-12);
            const back = alignmentFromDesign({ horizontal: [{ kind, start: end.point, startDirection: end.headingDegrees / 180 * Math.PI + Math.PI, startRadius: -300, endRadius: 0, length: 80 }] });
            const p = back.at(80).point;
            close(p[0], 0, kind === 'CUBIC' ? 1e-2 : 1e-9);
            close(p[1], 0, kind === 'CUBIC' ? 1e-2 : 1e-9);
        }
    });
});

describe('nearest', () => {
    it('agrees with the first of locate, and takes an end the point lies past', () => {
        const a = alignmentFromDesign({ horizontal: turn });
        for (const p of [[20, 3], [140, 40], [160, 130], [75, 50]] as [number, number][]) {
            const n = a.nearest(p), l = a.locate(p)[0];
            expect(Math.abs(n.distanceAlong - l.distanceAlong)).toBeLessThan(1e-9);
        }
        expect(a.nearest([-5, 2]).beyond).toBe('start');
        expect(a.nearest([152, 160]).beyond).toBe('end');
    });
});

describe('a point outside a kink', () => {
    // An arc and the line after it meet with a turn of about 1e-6 rad; a
    // point 0.008 mm off the join, outside the kink, has its nearest point at
    // the join itself, past the end of one and before the start of the other.
    const a = alignmentFromDesign({ horizontal: [
        { kind: 'CIRCULARARC', start: [0, 0], startDirection: 0.00032061521242177093, startRadius: 30.480181819749962, endRadius: 30.480181819749962, length: 20.685476628386386 },
        { kind: 'LINE', start: [869983.6029381122 - 869964.4713131826, 387140.4596902368 - 387133.69972059946], startDirection: 0.678974981379169, length: 39.81936811699839 },
    ] });
    const p: [number, number] = [869983.6029464058 - 869964.4713131826, 387140.45967995934 - 387133.69972059946];
    it('nearest and locate find the join', () => {
        const n = a.nearest(p);
        expect(n.beyond).toBeUndefined();
        close(n.distanceAlong, 20.685476628386386, 1e-6);
        expect(Math.abs(n.offset)).toBeLessThan(2e-5);
        const l = a.locate(p, 1);
        expect(l.length).toBeGreaterThan(0);
        close(l[0].distanceAlong, 20.685476628386386, 1e-6);
    });
});
