/**
 * A long, nearly straight ellipse edge is split at the point asked for.
 *
 * A plane almost along a cylinder's axis cuts it in an ellipse whose long
 * axis is millions of times its short one; the edge is a few units of it.
 * `splitEdge` read the point's angle through the ellipse's affine
 * pull-back, which loses it there: the new vertex went 1.3e-4 along the
 * edge from the point, at a weld of 2.1e-6, and the two solids' seams
 * ended apart (fuzz hunt fb9ff3ce53, run 104: a rod united with a sliver
 * of its own wall, refused in one frame and answered in the other).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { EllipseCurve } from './EdgeCurve';
import { pointOnEllipse } from '../math/EllipseMath';

/** The curve of the hunt case's edge, as saved. */
const LONG: EllipseCurve = {
    type: 'ellipse',
    center: new Vector3(-2917207.481765287, 4022855.420437553, -454570.01394079864),
    axisU: new Vector3(-0.3274027772616306, -0.2675734728642706, -0.2668555003381502),
    axisV: new Vector3(2923060.3962171418, -4030912.6030377373, 455479.43373162334),
    startAngle: 1.6340555916651227,
    sweepAngle: 0.000004745375029069298,
};

describe('splitting a long, nearly straight ellipse edge', () => {
    it.each([0.4997180301148747, 0.5001595129205417, 0.1, 0.9])('puts the new vertex at the point asked for (t = %s)', (t) => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(pointOnEllipse(LONG, 0));
        const { edge } = mesh.makeEdgeVertex(v0, pointOnEllipse(LONG, 1));
        edge.curve = LONG;
        edge.twin!.curve = LONG;
        const p = pointOnEllipse(LONG, t);
        const v = mesh.splitEdge(edge, p);
        // The point is on the curve to rounding at this size (the center is 5e6 away): well within a weld of 1e-6.
        expect(v.position.distanceTo(p)).toBeLessThan(1e-8);
    });
});
