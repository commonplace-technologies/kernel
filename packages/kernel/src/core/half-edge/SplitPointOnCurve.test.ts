/**
 * The imprint splits an exact edge at a point on its curve, not at the
 * cut's solved end beside it (ABC 0007-00073076: a ruling's end 8.6e-10
 * off an arc rim, against the arc's band of 2.8e-10).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { splitEdgeForImprint } from './Imprint';
import { splitPointOnEdgeCurve } from './SplitPointOnCurve';
import { nearestPointOnArc, pointOnArc } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';
import { setEdgeTolerance } from './ToleranceOps';
import type { HalfEdge } from './HalfEdgeMesh';

const rimOf = (wall: ReturnType<typeof buildMonogonSolid>['wall'], mesh: ReturnType<typeof buildMonogonSolid>['mesh']): HalfEdge => {
    const arcs = mesh.getFaceHalfEdges(wall, 'outer').filter((h) => h.curve.type === 'arc');
    // The top rim: the arc at the largest z.
    return arcs.reduce((a, b) => (a.vertex.position.z >= b.vertex.position.z ? a : b));
};

describe('splitting an exact edge for the imprint', () => {
    it('puts the vertex on the arc when the cut ends a hair off it', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 0.04, height: 0.1 });
        const rim = rimOf(wall, mesh);
        if (rim.curve.type !== 'arc') throw new Error('no arc rim');
        const onArc = pointOnArc(rim.curve, 0.3);
        // The cut's end: 8.6e-10 off the rim, square to its plane.
        const p = onArc.clone().add(new Vector3(0, 0, 8.6e-10));
        const v = splitEdgeForImprint(mesh, rim, p);
        expect(nearestPointOnArc(rim.curve, v.position).distance).toBeLessThan(1e-15);
        expect(v.position.distanceTo(onArc)).toBeLessThan(1e-15);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('puts the vertex on a line square to it', () => {
        const a = new Vector3(0, 0, 0), b = new Vector3(2, 0, 0);
        const h = { tol: undefined, twin: { tol: undefined }, curve: { type: 'line' } } as unknown as HalfEdge;
        expect(splitPointOnEdgeCurve(h, a, b, new Vector3(0.5, 1e-9, -1e-9)).toArray()).toEqual([0.5, 0, 0]);
    });

    it('leaves the point where it is on a tolerant edge, which holds its tube', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 0.04, height: 0.1 });
        const rim = rimOf(wall, mesh);
        setEdgeTolerance(rim, 1e-6);
        const p = new Vector3(0.04, 0, 0.1 + 5e-7);
        expect(splitPointOnEdgeCurve(rim, rim.vertex.position, rim.vertex.position, p).toArray()).toEqual(p.toArray());
    });
});
