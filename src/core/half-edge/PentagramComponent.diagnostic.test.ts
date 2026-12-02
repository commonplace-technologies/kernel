/**
 * Diagnostic — triple-click on a face should select all
 * connected geometry (every face, every half-edge, every vertex
 * of the connected component). A report named 2 specific
 * pentagon edges missing from the resulting selection on an
 * asymmetric pentagram. This test loads the user's mesh JSON
 * and asserts `getConnectedComponent` returns the full set:
 * 6 faces + 30 half-edges + 10 vertices = 46 IDs.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import meshJson from './PentagramComponent.fixture.json' with { type: 'json' };

describe('getConnectedComponent on pentagram', () => {
    it('triple-click on any face selects all 6 + 30 + 10 = 46 ids', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(meshJson);
        expect(mesh.faces.size).toBe(6);
        expect(mesh.halfEdges.size).toBe(30);
        expect(mesh.vertices.size).toBe(10);

        const counts: { from: string; faces: number; edges: number; verts: number; total: number }[] = [];
        for (const face of mesh.faces.values()) {
            const component = mesh.getConnectedComponent(face.id);
            const ids = Array.from(component);
            const faceIds = ids.filter((id) => mesh.faces.has(id)).length;
            const edgeIds = ids.filter((id) => mesh.halfEdges.has(id)).length;
            const vertIds = ids.filter((id) => mesh.vertices.has(id)).length;
            counts.push({
                from: face.id.slice(0, 4),
                faces: faceIds,
                edges: edgeIds,
                verts: vertIds,
                total: ids.length,
            });
        }

        for (const c of counts) {
            console.log(`from face ${c.from}: faces=${c.faces} edges=${c.edges} verts=${c.verts} total=${c.total}`);
        }

        for (const c of counts) {
            expect(c.faces, `from ${c.from} faces`).toBe(6);
            expect(c.edges, `from ${c.from} edges`).toBe(30);
            expect(c.verts, `from ${c.from} verts`).toBe(10);
        }
    });
});
