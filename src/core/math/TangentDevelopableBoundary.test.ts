import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { RationalBezierCubic } from '../half-edge/EdgeCurve';
import type { NurbsCurveCubic } from './NurbsMath';
import { pointOnRationalBezierGeneral } from './BezierGeneralMath';
import { pointOnTangentDevelopable } from './TangentDevelopableMath';
import { tangentDevelopableBoundaryPieces } from './TangentDevelopableBoundary';

const rational: RationalBezierCubic = {
    type: 'rational-bezier-cubic',
    controls: [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(3, 2, 1), new Vector3(4, 0, 2)],
    weights: [1, 0.6, 1.7, 1.2],
};

const nurbs: NurbsCurveCubic = {
    degree: 3,
    controls: [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, 3, 1), new Vector3(4, 2, 0), new Vector3(5, 0, 1)],
    weights: [1, 2, 0.5, 1.5, 1],
    knots: [0, 0, 0, 0, 0.3, 1, 1, 1, 1],
};

function worstMiss(directrix: RationalBezierCubic | NurbsCurveCubic, s: number): number {
    const surface = { type: 'tangent-developable' as const, directrix, sRange: [-1, 1] as const };
    let worst = 0;
    for (const { curve, lo, hi } of tangentDevelopableBoundaryPieces(directrix, s)) {
        for (let i = 0; i <= 20; i++) {
            const u = i / 20;
            const got = pointOnRationalBezierGeneral(curve, u);
            const want = pointOnTangentDevelopable(surface, lo + (hi - lo) * u, s);
            worst = Math.max(worst, got.distanceTo(want));
        }
    }
    return worst;
}

describe('tangent developable boundary, exact (carriers K6)', () => {
    it('is the surface curve at constant s over a rational cubic directrix', () => {
        const pieces = tangentDevelopableBoundaryPieces(rational, 0.4);
        expect(pieces).toHaveLength(1);
        expect(pieces[0].curve.controls).toHaveLength(7);
        expect(pieces[0].curve.weights.every((w) => w > 0)).toBe(true);
        for (const s of [-0.7, 0, 0.4, 1.3]) expect(worstMiss(rational, s)).toBeLessThan(1e-12);
    });

    it('is one piece per span over a NURBS directrix, each the surface curve', () => {
        const pieces = tangentDevelopableBoundaryPieces(nurbs, 0.25);
        expect(pieces.map((p) => [p.lo, p.hi])).toEqual([[0, 0.3], [0.3, 1]]);
        for (const s of [-0.5, 0.25, 0.9]) expect(worstMiss(nurbs, s)).toBeLessThan(1e-12);
    });

    it('meets at the span breaks', () => {
        const [a, b] = tangentDevelopableBoundaryPieces(nurbs, 0.6);
        expect(a.curve.controls[6].distanceTo(b.curve.controls[0])).toBeLessThan(1e-12);
    });
});
