/**
 * ADR-083 Phase 2, Wave 1 — the cutter's line × line parallel gate is a
 * sin² test (`D < 1e-8 · |u|²|v|²`), the same as the absolute `D < 1e-8`
 * for two unit segments.
 *
 * Before: `D = |u|²|v|² − (u·v)²` against an absolute 1e-8 (length⁴), so
 * two segments with `|u|·|v| < 1e-4` never crossed — every pair of edges
 * on a 2 mm model.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import { segmentCrossing, type CurveRef } from './CurveIntersection';
import { LINE_CURVE } from '../half-edge/EdgeCurve';

const seg = (a: Vector3, b: Vector3): CurveRef => ({ curve: LINE_CURVE, start: a, end: b });

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('segmentCrossing at %s scale behaves as at unit scale', (_label, s) => {
    const tol = 1e-9 * s;

    it('two crossing segments meet where they cross', () => {
        const hit = segmentCrossing(
            seg(new Vector3(0, 0, 0), new Vector3(0.3 * s, 0, 0)),
            seg(new Vector3(0.1 * s, -0.1 * s, 0), new Vector3(0.1 * s, 0.2 * s, 0)),
            tol,
        );
        expect(hit).not.toBeNull();
        expect(hit!.point.distanceTo(new Vector3(0.1 * s, 0, 0))).toBeLessThan(1e-12 * s);
        expect(hit!.tA).toBeCloseTo(1 / 3, 12);
    });

    it('two segments 1e-5 rad off parallel are parallel', () => {
        expect(segmentCrossing(
            seg(new Vector3(0, 0, 0), new Vector3(0.3 * s, 0, 0)),
            seg(new Vector3(0.1 * s, 0, 0), new Vector3(0.4 * s, 0.3 * s * 1e-5, 0)),
            tol,
        )).toBeNull();
    });

    it('two segments 1e-3 rad apart that cross are not parallel', () => {
        const hit = segmentCrossing(
            seg(new Vector3(0, 0, 0), new Vector3(0.3 * s, 0, 0)),
            seg(new Vector3(0, -0.15 * s * 1e-3, 0), new Vector3(0.3 * s, 0.15 * s * 1e-3, 0)),
            tol,
        );
        expect(hit).not.toBeNull();
        expect(hit!.tA).toBeCloseTo(0.5, 9);
    });
});
