/**
 * `HalfEdgeMesh.nearestPointOnEdge` — a point found NEAR an edge is split
 * ON it (found by the tool fuzzer, `offset-disc-and-chord-arc-gap`): `splitEdge`
 * cut an arc at the point's angle and put the new vertex at the point
 * given, so a point off the arc left the sub-arcs' ends off their vertex.
 * Since fuzz hunt bucket 1f6a46c440 `splitEdge` itself puts the vertex on
 * the arc at that angle, as it does on a freeform curve.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';

import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';

function quarterArc(): { mesh: HalfEdgeMesh; arc: ArcCurve } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(3, 0, 0));
    const b = mesh.addVertex(new Vector3(0, 3, 0));
    const arc: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 3,
        refAxis: new Vector3(1, 0, 0), startAngle: 0, sweepAngle: Math.PI / 2,
    };
    mesh.makeArcEdge(a, b, arc);
    return { mesh, arc };
}

describe('nearestPointOnEdge (found by the tool fuzzer)', () => {
    it('splits an arc found 7e-3 off a point at the arc, and the arc still ends at its vertices', () => {
        const { mesh } = quarterArc();
        const p = new Vector3(Math.SQRT1_2, Math.SQRT1_2, 0).multiplyScalar(3 + 7e-3);
        const edge = mesh.findEdgeAtPoint(p);
        expect(edge).not.toBeNull();
        const on = mesh.nearestPointOnEdge(edge!, p)!;
        expect(on.length()).toBeCloseTo(3, 12);
        const v = mesh.splitEdge(edge!, on);
        expect(v.position.distanceTo(on)).toBe(0);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('splitting at the unprojected point puts the vertex on the arc at its angle', () => {
        const { mesh } = quarterArc();
        const p = new Vector3(Math.SQRT1_2, Math.SQRT1_2, 0).multiplyScalar(3 + 7e-3);
        const v = mesh.splitEdge(mesh.findEdgeAtPoint(p)!, p);
        expect(v.position.distanceTo(new Vector3(Math.SQRT1_2, Math.SQRT1_2, 0).multiplyScalar(3))).toBeLessThan(1e-12);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('projects onto a line segment, clamped to its ends', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(4, 0, 0));
        const e = mesh.makeFaceEdge(a, b);
        expect(mesh.nearestPointOnEdge(e, new Vector3(1, 0.05, 0))!.toArray()).toEqual([1, 0, 0]);
        expect(mesh.nearestPointOnEdge(e, new Vector3(5, 0.05, 0))!.toArray()).toEqual([4, 0, 0]);
    });
});
