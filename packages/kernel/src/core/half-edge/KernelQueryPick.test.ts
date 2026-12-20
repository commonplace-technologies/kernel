import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { kernelQuery } from './KernelQuery';

function cube() {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return { mesh, q: kernelQuery(mesh)! };
}

describe('KernelQuery picking', () => {
    it('pickFace: the first face a ray meets, on its surface', () => {
        const { q } = cube();
        const hit = q.pickFace([0.25, 0.5, 5], [0, 0, -1]);
        expect(hit).not.toBeNull();
        expect(hit!.distance).toBeCloseTo(4, 9);
        expect(hit!.point[2]).toBeCloseTo(1, 9);
        expect(q.face(hit!.faceId)!.normal![2]).toBeCloseTo(1, 9); // the top, not the bottom behind it
    });

    it('pickFace: a miss, a ray pointing away, and a zero direction are null', () => {
        const { q } = cube();
        expect(q.pickFace([5, 5, 5], [0, 0, -1])).toBeNull();
        expect(q.pickFace([0.5, 0.5, 5], [0, 0, 1])).toBeNull();
        expect(q.pickFace([0.5, 0.5, 5], [0, 0, 0])).toBeNull();
    });

    it('pickFace: passes over hidden faces', () => {
        const { mesh, q } = cube();
        const top = q.pickFace([0.25, 0.5, 5], [0, 0, -1])!.faceId;
        mesh.faces.get(top)!.hidden = true;
        const next = q.pickFace([0.25, 0.5, 5], [0, 0, -1])!;
        expect(next.faceId).not.toBe(top);
        expect(next.point[2]).toBeCloseTo(0, 9);
    });

    it('pickEdge: the edge nearest a ray, within the gap', () => {
        const { q } = cube();
        // Down past the top edge along y = 0, at x = 0.5, a little outside it.
        const hit = q.pickEdge([0.5, -0.01, 5], [0, 0, -1], 0.05);
        expect(hit).not.toBeNull();
        expect(hit!.gap).toBeCloseTo(0.01, 9);
        expect(hit!.point[0]).toBeCloseTo(0.5, 9);
        expect(hit!.point[1]).toBeCloseTo(0, 9);
        expect(hit!.point[2]).toBeCloseTo(1, 9);
        expect(q.edge(hit!.edgeId)!.faceIds).toHaveLength(2);
        expect(q.pickEdge([0.5, -0.01, 5], [0, 0, -1], 0.001)).toBeNull();
    });
});
