/**
 * Validator rule 8e reads a flat face's curved hole as drawn when the
 * face's outer loop is straight.
 *
 * The crossing test read every edge of such a face by its chord. A hole
 * cut through a box's flat top by a part's rounded walls has a wide arc
 * whose chord passes the notch beside it, which the arc never meets: the
 * hole was reported as crossing itself, the exact subtract refused
 * `imprint:invalid` and the result fell back to an open BSP result
 * (ABC 0007 00077468). Rule 8e already read the edges as drawn on a face
 * with a curved outer loop; it now does so on a flat face whose inner
 * loops are curved and lie in its plane.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { pointOnArc } from '../math/ArcMath';
import type { ArcCurve } from './EdgeCurve';

/** A 6 × 6 square with a hole: a 135° arc of radius 1 below, closed by a notch whose middle edge crosses the arc's chord. */
function squareWithNotchedArcHole(notchTip: Vector3, movedTo?: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const sq = [[-3, -3], [3, -3], [3, 3], [-3, 3]].map(([x, y]) => new Vector3(x, y, 0));
    const corners = [mesh.addVertex(sq[0])];
    for (let i = 1; i < 4; i++) corners.push(mesh.makeEdgeVertex(corners[i - 1], sq[i]).vertex);
    mesh.makeFaceEdge(corners[3], corners[0]);

    const arc: ArcCurve = {
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1,
        startAngle: -3 * Math.PI / 4, sweepAngle: 3 * Math.PI / 4, refAxis: new Vector3(1, 0, 0),
    };
    const P = pointOnArc(arc, 0), Q = pointOnArc(arc, 1);
    expect(Q.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-12);
    const p = mesh.addVertex(P);
    const t = mesh.makeEdgeVertex(p, new Vector3(-0.2, 0.8, 0)).vertex;
    const u = mesh.makeEdgeVertex(t, notchTip).vertex;
    const q = mesh.makeEdgeVertex(u, Q).vertex;
    mesh.makeArcEdge(q, p, { ...arc, startAngle: 0, sweepAngle: -3 * Math.PI / 4 });
    // (A loop that crosses itself is not filled, so the crossing hole is
    // made by moving the notch's tip after the hole is cut.)
    if (movedTo) u.position.copy(movedTo);
    return mesh;
}

describe('validator rule 8e — a curved hole in a flat face with a straight outline is read as drawn', () => {
    it('a notch past the arc\'s chord but inside the arc does not cross it', () => {
        const mesh = squareWithNotchedArcHole(new Vector3(0.3, -0.6, 0));
        const face = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1);
        expect(face).toBeTruthy();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a notch out past the arc still crosses it', () => {
        const mesh = squareWithNotchedArcHole(new Vector3(0.3, -0.6, 0), new Vector3(0.3, -1.2, 0));
        expect([...mesh.faces.values()].some((f) => f.innerLoops.length === 1)).toBe(true);
        expect(validateMesh(mesh).some((e) => /innerLoops\[0\] edge .* crosses innerLoops\[0\] edge/.test(e))).toBe(true);
    });
});
