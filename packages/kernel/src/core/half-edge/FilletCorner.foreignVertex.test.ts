/**
 * The corner fillet where a tangent point lands on a corner of another
 * part that lies in the sketch's plane but is not joined to it (fuzz
 * nightly, seed 23, https://github.com/commonplace-technologies/kernel/issues/1436):
 * refused at that radius, the model unchanged; another radius is made.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { filletCorner } from './FilletCorner';
// (Loads the arrangement: a loop the fillet closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

const R = 1.7652082443237305;

/**
 * A free sketch triangle at z = 0 whose long side runs through a corner of
 * a hexagonal prism standing 5e-9 above it; the edges at the triangle's
 * corner outside the prism, 0.1 from the prism's corner.
 */
function triangleBesidePrism(): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge; A: Vector3; B: Vector3 } {
    const mesh = new HalfEdgeMesh();
    const C = new Vector3(-1.8652082681655884, 0, 0), A = new Vector3(0, 0, 0), B = new Vector3(0, -0.10000000149011612, 0);
    const [c, a, b] = [C, A, B].map((p) => mesh.addVertex(p));
    mesh.makeFaceEdge(c, a);
    mesh.makeFaceEdge(a, b);
    mesh.makeFaceEdge(b, c);
    const corners = Array.from({ length: 6 }, (_, i) => new Vector3(R * Math.cos((i * Math.PI) / 3), R * Math.sin((i * Math.PI) / 3), 4.772609862868649e-9));
    addPolygonPrismShell(mesh, corners, 0.5);
    const face = mesh.findHalfEdge(c, a)!.face ? mesh.findHalfEdge(c, a)! : mesh.findHalfEdge(a, c)!;
    const into = face.face === mesh.findHalfEdge(b, c)?.face ? mesh.findHalfEdge(b, c)! : mesh.findHalfEdge(c, b)!;
    return { mesh, a: face, b: into, A, B };
}

describe('filletCorner beside another part\'s corner', () => {
    it('refuses when a tangent point lands on the other part\'s corner, and leaves the model as it was', () => {
        const { mesh, a, b, A, B } = triangleBesidePrism();
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        // Setback 0.1: the tangent point on the long side is 1e-8 from the prism's corner.
        const r = filletCorner(mesh, a, b, 0.00267874322926136, { firstSide: A.clone(), secondSide: B.clone() });
        expect(r.ok).toBe(false);
        expect(r.ok === false && r.reason).toBe('invalid-geometry');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('rounds the same corner at a radius whose tangent points miss the prism', () => {
        const { mesh, a, b, A, B } = triangleBesidePrism();
        const r = filletCorner(mesh, a, b, 0.002, { firstSide: A.clone(), secondSide: B.clone() });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
