/**
 * `makeFaceEdge` from a corner of a flat face to the tip of loose lines
 * drawn into it, when those lines leave the face across its edge on their
 * way to the tip (fuzz hunt bucket 2f372b6604): a line from a corner to
 * the middle, bent at a point outside the face past its far side, with no
 * vertex where it crosses that side. The split takes the lines into the
 * new loops, and the face's outline crossed itself (validator rule 8g).
 * It is refused, typed, the mesh untouched; a run that stays inside the
 * face still divides it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { NonManifoldRejection } from './NonManifoldRejection';
import { validateMesh } from './MeshValidator';

/** A flat 2 × 2 square in z = 0, corners counterclockwise from (-1, -1). */
function square(): { mesh: HalfEdgeMesh; corners: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const c0 = mesh.addVertex(new Vector3(-1, -1, 0));
    const c1 = mesh.makeEdgeVertex(c0, new Vector3(1, -1, 0)).vertex;
    const c2 = mesh.makeEdgeVertex(c1, new Vector3(1, 1, 0)).vertex;
    const c3 = mesh.makeEdgeVertex(c2, new Vector3(-1, 1, 0)).vertex;
    mesh.makeFaceEdge(c3, c0);
    return { mesh, corners: [c0, c1, c2, c3] };
}

/** A line from `from` to the square's middle, bent at `bend`; returns its tip. */
function bentLineToMiddle(mesh: HalfEdgeMesh, from: Vertex, bend: Vector3): Vertex {
    const { edge, vertex } = mesh.makeEdgeVertex(from, new Vector3(0, 0, 0));
    mesh.splitEdge(edge, bend);
    return vertex;
}

describe('makeFaceEdge: a chord to loose lines that leave the face', () => {
    it('refuses a chord to lines bent out past the far side, the mesh untouched', () => {
        const { mesh, corners: [c0, , c2] } = square();
        const tip = bentLineToMiddle(mesh, c2, new Vector3(-2, 0.2, 0));
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.makeFaceEdge(c0, tip)).toThrow(NonManifoldRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('still divides the face along a chord to lines bent inside it', () => {
        const { mesh, corners: [c0, , c2] } = square();
        const tip = bentLineToMiddle(mesh, c2, new Vector3(-0.5, 0.5, 0));
        mesh.makeFaceEdge(c0, tip);
        expect(mesh.faces.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
