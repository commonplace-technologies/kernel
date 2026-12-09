import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { EdgeCurve, SurfaceTrim } from './EdgeCurve';
import type { RailTrimRim } from '../math/RailPairEval';
import { EDGE_KIND_CARRIER, curveCarrierKind, curveOnSurfaceOf, isByValueSurfaceBorne, isCurveOnSurface, isIntersection, isSurfaceBorne, sliceUVCurve, splitUVCurve, uvCurveAt } from './CurveCarrier';
import type { UVArc, UVLine } from './EdgeCurve';

const rails = {
    railA: { type: 'segment', start: new Vector3(0, 0, 0), end: new Vector3(1, 0, 0) },
    railB: { type: 'segment', start: new Vector3(0, 1, 0), end: new Vector3(1, 1, 0) },
} as unknown as RailTrimRim['host'];
const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: 'f1', uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 1] } };
const rim: RailTrimRim = { type: 'trim-rim', host: rails, uvCurve: { type: 'uv-line', start: [0, 0.5], end: [1, 0.5] }, offset: 0.25 };

describe('curve carriers (plan 202 K3)', () => {
    it('reads both trim kinds as one curve-on-surface carrier', () => {
        expect(curveCarrierKind(trim)).toBe('curve-on-surface');
        expect(curveCarrierKind(rim)).toBe('curve-on-surface');
        expect(isCurveOnSurface(trim) && isCurveOnSurface(rim)).toBe(true);
        expect(curveCarrierKind(null)).toBe('line');
    });

    it('isSurfaceBorne is exactly the curve-on-surface and intersection carriers', () => {
        for (const type of Object.keys(EDGE_KIND_CARRIER) as EdgeCurve['type'][]) {
            const carrier = EDGE_KIND_CARRIER[type];
            expect(isSurfaceBorne({ type })).toBe(carrier === 'curve-on-surface' || carrier === 'intersection');
            expect(isCurveOnSurface({ type })).toBe(carrier === 'curve-on-surface');
            expect(isIntersection({ type })).toBe(carrier === 'intersection');
            // Every surface-borne kind but the by-id trim carries its surfaces by value (K4).
            expect(isByValueSurfaceBorne({ type })).toBe(isSurfaceBorne({ type }) && type !== 'surface-trim');
        }
    });

    it('gives the same view of either binding, sharing the curve\'s own objects', () => {
        const a = curveOnSurfaceOf(trim)!;
        expect(a.offset).toBe(0);
        expect(a.uvCurve).toBe(trim.uvCurve);
        expect(a.host).toEqual({ binding: 'by-id', hostFaceId: 'f1' });
        const b = curveOnSurfaceOf(rim)!;
        expect(b.offset).toBe(0.25);
        expect(b.uvCurve).toBe(rim.uvCurve);
        expect(b.host.binding === 'by-value' && b.host.rails).toBe(rails);
        expect(curveOnSurfaceOf({ type: 'line' })).toBeNull();
    });
});

describe('plain (u, v) curves, one reading for both bindings (plan 202 K3b)', () => {
    const line: UVLine = { type: 'uv-line', start: [0.1, 0.7], end: [0.9, 0.3] };
    const arc: UVArc = { type: 'uv-arc', center: [0.5, 0.5], radius: 0.3, startAngle: 0.2, sweepAngle: 2.5 };
    const ts = [0, 0.125, 1 / 3, 0.5, 0.9, 1];

    it('reads a point exactly as the four readers it replaced did', () => {
        for (const t of ts) {
            expect(uvCurveAt(line, t)).toEqual([0.1 + (0.9 - 0.1) * t, 0.7 + (0.3 - 0.7) * t]);
            const a = 0.2 + t * 2.5;
            expect(uvCurveAt(arc, t)).toEqual([0.5 + 0.3 * Math.cos(a), 0.5 + 0.3 * Math.sin(a)]);
        }
    });

    it('splits with the outer ends kept exactly and the pieces meeting at t', () => {
        const [a, b] = splitUVCurve(line, 1 / 3);
        expect(a.start).toEqual(line.start);
        expect(b.end).toEqual(line.end);
        expect(a.end).toEqual(b.start);
        expect(a.start).not.toBe(line.start);
        const [p, q] = splitUVCurve(arc, 0.4);
        expect(p.startAngle).toBe(arc.startAngle);
        expect(q.startAngle).toBe(arc.startAngle + arc.sweepAngle * 0.4);
        expect(p.sweepAngle + q.sweepAngle).toBeCloseTo(arc.sweepAngle, 15);
        expect(p.center).not.toBe(arc.center);
    });

    it('slices a stretch whose ends are the curve read at t0 and t1', () => {
        const s = sliceUVCurve(line, 0.25, 0.75);
        expect(s.start).toEqual(uvCurveAt(line, 0.25));
        expect(s.end).toEqual(uvCurveAt(line, 0.75));
        const r = sliceUVCurve(arc, 0.25, 0.75);
        expect(uvCurveAt(r, 0)).toEqual(uvCurveAt(arc, 0.25));
        expect(r.radius).toBe(arc.radius);
    });
});
