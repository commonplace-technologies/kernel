// Regression for docs/limitations/retired/a-vertex-erase-healed-the-vertex-it-was-taking-apart-and-kept-the-edge.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Vertex } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { eraseVertices } from '../../controller/EraseController';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// A vertex erase on the LEGACY path (off the z = 0 sketch plane, where the
// arrangement route declines): a T whose bar divides a face and whose stem
// is a dead-end wire in one half. CLOSED 2026-10-02.
//
// `pickIncidentHalfEdge` takes the stem first, whatever the draw order (it
// is the only non-dividing edge). The embedded-wire branch of `eraseOne`
// healed both of the stem's ends, the foot was by then a degree-2 collinear
// pass-through of the bar, and it was healed away: `eraseVertices` reported
// one edge erased and the bar stayed, still dividing the face.
//
// Every heal in `eraseOne` now skips the vertex being erased
// (`keepUnhealed`), as the arrangement routes do. It rests on the
// embedded-wire branch rescuing its loop anchors: with the foot kept, the
// bar's first half merges the two faces and its second half is a dead-end
// wire of the merged face.
// ---------------------------------------------------------------------------

describe('regression: a vertex erase on the legacy path heals the vertex away after a dead-end wire (found 2026-10-02) — CLOSED 2026-10-02', () => {
    // Tilted and off-origin, so nothing routes through the z = 0 sketch plane.
    const u = new Vector3(0.62, 0.71, 0.33).normalize();
    const n = u.clone().cross(new Vector3(-0.4, 0.2, 0.9)).normalize();
    const w = n.clone().cross(u).normalize();
    const at = (x: number, y: number) =>
        new Vector3(13.75, -6.25, 4.5).addScaledVector(u, x).addScaledVector(w, y);

    function dividedRectangleWithStem(): { mesh: HalfEdgeMesh; foot: Vertex } {
        const mesh = new HalfEdgeMesh();
        const draw = (a: Vector3, b: Vector3) => {
            const va = mesh.findVertexAt(a, 1e-6) ?? mesh.addVertex(a);
            const vb = mesh.findVertexAt(b, 1e-6) ?? mesh.addVertex(b);
            sketchDrawSegment(mesh, va, vb);
        };
        const ring = [at(0, 0), at(4, 0), at(4, 1), at(4, 3), at(0, 3), at(0, 1)];
        for (let i = 0; i < 6; i++) draw(ring[i], ring[(i + 1) % 6]);
        draw(at(0, 1), at(2, 1));
        draw(at(2, 1), at(4, 1));
        draw(at(2, 1), at(2, 2));
        return { mesh, foot: mesh.findVertexAt(at(2, 1), 1e-6)! };
    }
    const counts = (mesh: HalfEdgeMesh) => [mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size];

    it('removes all three edges at the vertex and gives the rectangle back whole', () => {
        const { mesh, foot } = dividedRectangleWithStem();
        expect(counts(mesh)).toEqual([8, 9, 2]);
        expect(validateMesh(mesh)).toEqual([]);

        const result = eraseVertices(mesh, new Set([foot.id]));

        expect(result.edgesErased).toBe(3);
        expect(mesh.vertices.has(foot.id)).toBe(false);
        expect(counts(mesh)).toEqual([4, 4, 1]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});