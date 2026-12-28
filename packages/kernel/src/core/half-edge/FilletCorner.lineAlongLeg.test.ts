/**
 * The corner fillet where a loose line leaves the corner along a leg,
 * within the vertex match band of it at the tangent point (fuzz hunt
 * bucket 3a1558905d, third cause): refused at that radius, the model
 * unchanged; a line farther from the leg leaves the fillet made.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { filletCorner } from './FilletCorner';
// (Loads the arrangement: a loop the fillet closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

/**
 * A free triangle in the plane y = 0 with a loose line from its corner C
 * to `tip`, and the two sides at C within the face.
 */
function triangleWithLine(tip: Vector3): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge; A: Vector3; B: Vector3; C: Vector3 } {
    const mesh = new HalfEdgeMesh();
    const A = new Vector3(10, 0, 0), C = new Vector3(0, 0, -4), B = new Vector3(0, 0, 0);
    const [a, c, b] = [A, C, B].map((p) => mesh.addVertex(p));
    mesh.makeFaceEdge(a, c);
    mesh.makeFaceEdge(c, b);
    mesh.makeFaceEdge(b, a);
    mesh.makeFaceEdge(c, mesh.addVertex(tip));
    const ac = mesh.findHalfEdge(a, c)!.face ? mesh.findHalfEdge(a, c)! : mesh.findHalfEdge(c, a)!;
    const cb = mesh.findHalfEdge(c, b)!.face === ac.face ? mesh.findHalfEdge(c, b)! : mesh.findHalfEdge(b, c)!;
    return { mesh, a: ac, b: cb, A, B, C };
}

/** The radius whose tangent points are `setback` from the corner C. */
function radiusAt(A: Vector3, B: Vector3, C: Vector3, setback: number): number {
    const theta = A.clone().sub(C).normalize().angleTo(B.clone().sub(C).normalize());
    return setback * Math.tan(theta / 2);
}

describe('filletCorner with a loose line along a leg', () => {
    it('refuses when the line runs within the match band of a tangent point, and leaves the model as it was', () => {
        const { mesh, a, b, A, B, C } = triangleWithLine(new Vector3(0, 1e-4, 0));
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        const r = filletCorner(mesh, a, b, radiusAt(A, B, C, 0.4), { firstSide: A.clone(), secondSide: B.clone() });
        expect(r.ok).toBe(false);
        expect(r.ok === false && r.reason).toBe('invalid-geometry');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('rounds the corner when the line stands clear of the tangent points', () => {
        const { mesh, a, b, A, B, C } = triangleWithLine(new Vector3(0, 1, 0));
        const r = filletCorner(mesh, a, b, radiusAt(A, B, C, 0.4), { firstSide: A.clone(), secondSide: B.clone() });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
