/**
 * ADR-126 D4 (D7's erase / coplanar-merge row): across a tolerant edge the
 * coplanar test reads the edge's tolerance. Two triangles folded along
 * their shared edge by a sag past the merge budget (1e-3 of their span)
 * stay two; the same fold within the shared edge's tolerance is one plane.
 * A large triangle far off sets the body's size, so the tolerance is
 * under the cap (1e-4 of the diagonal).
 */
import { describe, expect, it } from 'vitest';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';

/** The ridge r0 = (0,0,0) → r1 = (0,1,0), its wings dropped by `drop`; and a big triangle at x = 50. */
function folded(drop: number): HalfEdgeMesh {
    const p = [0, 0, 0, 0, 1, 0, -0.5, 0.5, -drop, 0.5, 0.5, -drop, 50, 0, 0, 150, 0, 0, 50, 100, 0];
    return meshGLToHalfEdge({
        numProp: 3,
        vertProperties: new Float64Array(p),
        triVerts: new Uint32Array([2, 0, 1, 0, 3, 1, 4, 5, 6]),
    });
}

const ridge = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].find((h) => h.face && h.twin?.face
    && h.vertex.position.x === 0 && h.twin.vertex.position.x === 0)!;

describe('coplanar merge across a tolerant edge (ADR-126 D4)', () => {
    it('a fold past the budget on an exact edge stays two faces', () => {
        const mesh = folded(4e-3);
        expect(mesh.faces.size).toBe(3);
        new MergeController(mesh).mergeCoplanarFaces();
        expect(mesh.faces.size).toBe(3);
    });

    it('the same fold within the shared edge\'s tolerance is one face', () => {
        const mesh = folded(4e-3);
        const h = ridge(mesh);
        h.tol = h.twin!.tol = 3e-3;
        new MergeController(mesh).mergeCoplanarFaces();
        expect(mesh.faces.size).toBe(2);
    });

    it('past the tolerance it stays two', () => {
        const mesh = folded(4e-3);
        const h = ridge(mesh);
        h.tol = h.twin!.tol = 1e-3;
        new MergeController(mesh).mergeCoplanarFaces();
        expect(mesh.faces.size).toBe(3);
    });
});
