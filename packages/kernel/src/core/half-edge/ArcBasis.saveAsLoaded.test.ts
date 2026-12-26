/**
 * An arc whose basis is a few ulps past the fixed point of
 * `normalizeArcBasis` (fuzz hunt bucket a9311b0f60: refAxis · normal was
 * 1.7764e-15, just over 8ε, after a push and a Unite) is saved as a load
 * reads it, so the saved state reads back as itself.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { edgeCurveFromJSON, edgeCurveToJSON, type ArcCurve } from './EdgeCurve';
import { ARC_BASIS_FIXED_POINT_EPS, isArcBasisOrthonormal } from './ArcBasis';

const arc: ArcCurve = {
    type: 'arc',
    center: new Vector3(3, 2, 2.5),
    normal: new Vector3(1, 0, 0),
    radius: 0.25,
    startAngle: -Math.PI,
    sweepAngle: Math.PI,
    refAxis: new Vector3(-1.776363944856031e-15, 9.736250781755905e-12, -1),
};

describe('an arc basis a few ulps off orthonormal', () => {
    it('is saved as it loads', () => {
        expect(isArcBasisOrthonormal(arc, ARC_BASIS_FIXED_POINT_EPS)).toBe(false);
        const saved = edgeCurveToJSON(arc);
        expect(edgeCurveToJSON(edgeCurveFromJSON(saved))).toEqual(saved);
        expect(isArcBasisOrthonormal(edgeCurveFromJSON(saved) as ArcCurve, ARC_BASIS_FIXED_POINT_EPS)).toBe(true);
    });

    it('keeps a basis already at the fixed point bit for bit', () => {
        const exact: ArcCurve = { ...arc, refAxis: new Vector3(0, 0, -1) };
        expect(edgeCurveToJSON(exact)).toMatchObject({ refAxis: [0, 0, -1] });
    });
});
