/**
 * A stretch of the curve two surfaces share whose end is asked at one of
 * the chart's own nodes, from a parameter a little short of it: the end
 * is read off the caller's point, so it IS that node, and the node is not
 * kept a second time. Kept twice, the first span of the piece joins two
 * copies of one point and the curve stands still over it: a nearest-point
 * search there ends on the copy, and the two operands of a Boolean ended
 * one cut 3e-5 apart (fuzz hunt fb9ff3ce53, run 104: a box's side cut a
 * cone loft along a circle ending on the box's edge, which grazes the cone).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { intersectionSheet } from './SurfaceIntersectionEdge.testutil';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import type { SurfaceIntersectionCurve } from './EdgeCurve';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** No two neighboring nodes are one: every span moves along the curve. */
function spansMove(c: SurfaceIntersectionCurve): boolean {
    return c.nodes.every((n, i) => i === 0 || n.some((x, k) => Math.abs(x - c.nodes[i - 1][k]) > PARAM_RESOLUTION));
}

describe('slicing the shared curve at one of its nodes', () => {
    it('an end asked a little before a node, at that node\'s point, is that node once', () => {
        const impl = surfaceIntersectionImplOrNull()!;
        const { curve } = intersectionSheet();
        const spans = curve.nodes.length - 1;
        const j = 2;
        const [at] = impl.pointsAt(curve, [j / spans]);
        const piece = impl.slice(curve, (j - 4 * PARAM_RESOLUTION) / spans, 1, [at, null])!;
        expect(piece).not.toBeNull();
        expect(spansMove(piece)).toBe(true);
        expect(piece.nodes.length).toBe(spans - j + 1);
        const [p0, mid] = impl.pointsAt(piece, [0, 0.5 / (piece.nodes.length - 1)]);
        expect(p0.distanceTo(at)).toBeLessThan(1e-9);
        expect(mid.distanceTo(at)).toBeGreaterThan(1e-3);
    });

    it('the same at the other end', () => {
        const impl = surfaceIntersectionImplOrNull()!;
        const { curve } = intersectionSheet();
        const spans = curve.nodes.length - 1;
        const j = spans - 2;
        const [at] = impl.pointsAt(curve, [j / spans]);
        const piece = impl.slice(curve, 0, (j + 4 * PARAM_RESOLUTION) / spans, [null, at])!;
        expect(piece).not.toBeNull();
        expect(spansMove(piece)).toBe(true);
        expect(piece.nodes.length).toBe(j + 1);
    });
});
