/**
 * Five basic face-detection checks. They began as the in-app test panel's
 * geometric tests (removed
 * 2026-11-09); these are the copies that run in the unit suite.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';

describe('face detection basics', () => {
  it('1. Triangle Creation — 3 vertices, 3 edges → 1 face', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v1);

    expect(mesh.faces.size).toBe(1);
  });

  it('2. Quad Creation — 4 vertices, 4 edges → 1 face', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);

    expect(mesh.faces.size).toBe(1);
  });

  it('3. Face Split (Diagonal) — split quad with diagonal → 2 faces', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);

    expect(mesh.faces.size).toBe(1);

    mesh.makeFaceEdge(v1, v3);

    expect(mesh.faces.size).toBe(2);
  });

  it('4. Edge Split — split edge at midpoint → 3 vertices', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const e1 = mesh.makeFaceEdge(v1, v2);

    mesh.splitEdge(e1, new Vector3(5, 0, 0));

    expect(mesh.vertices.size).toBe(3);
  });

  it('5. Extrude — extrude quad face → 8 verts, 5 faces', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);

    const baseFace = mesh.faces.values().next().value;
    expect(baseFace).toBeTruthy();

    mesh.extrudeFace(baseFace!, 5.0);

    expect(mesh.vertices.size).toBe(8);
    expect(mesh.faces.size).toBe(5);
  });
});

describe('Face Split topology verification', () => {
  it('diagonal split produces two valid triangular face loops', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);
    mesh.makeFaceEdge(v1, v3);

    // Both faces should be triangles (3 vertices each)
    for (const face of mesh.faces.values()) {
      const verts = mesh.getFaceVertices(face);
      expect(verts.length).toBe(3);

      // Verify loop closure and consistency
      let h = face.outerLoop!;
      const start = h;
      let count = 0;
      do {
        expect(h.face).toBe(face);
        expect(h.next).toBeTruthy();
        expect(h.prev).toBeTruthy();
        expect(h.next!.prev).toBe(h);
        expect(h.prev!.next).toBe(h);
        h = h.next!;
        count++;
      } while (h !== start && count < 10);
      expect(count).toBe(3);
      expect(h).toBe(start); // loop closed
    }
  });

  it('splitting a triangle via edge split + connect produces 2 faces', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(5, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v1);
    expect(mesh.faces.size).toBe(1);

    // Split edge v1→v2 at midpoint, then connect midpoint to v3
    const e12 = mesh.findHalfEdge(v1, v2)!;
    const vMid = mesh.splitEdge(e12, new Vector3(5, 0, 0));
    mesh.makeFaceEdge(vMid, v3);

    expect(mesh.faces.size).toBe(2);
  });

  it('pentagon split by diagonal produces triangle + quad', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(12, 8, 0));
    const v4 = mesh.addVertex(new Vector3(5, 12, 0));
    const v5 = mesh.addVertex(new Vector3(-2, 8, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v5);
    mesh.makeFaceEdge(v5, v1);
    expect(mesh.faces.size).toBe(1);

    // Split: v1→v3 → triangle(v1,v2,v3) + quad(v1,v3,v4,v5)
    mesh.makeFaceEdge(v1, v3);
    expect(mesh.faces.size).toBe(2);

    const sizes = [...mesh.faces.values()].map(f => mesh.getFaceVertices(f).length).sort();
    expect(sizes).toEqual([3, 4]);
  });

  it('double diagonal split: quad → 2 triangles, both valid', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);

    mesh.makeFaceEdge(v1, v3);
    expect(mesh.faces.size).toBe(2);

    // Both should be triangles with proper twin links on the diagonal
    const diagonal = mesh.findHalfEdge(v1, v3);
    expect(diagonal).toBeTruthy();
    expect(diagonal!.twin).toBeTruthy();
    expect(diagonal!.face).toBeTruthy();
    expect(diagonal!.twin!.face).toBeTruthy();
    expect(diagonal!.face).not.toBe(diagonal!.twin!.face);
  });

  it('vertex circulation visits all edges after face split', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);
    mesh.makeFaceEdge(v1, v3);

    // v1 should have 3 outgoing edges: to v2, v3, v4
    const destinations = new Set<string>();
    let h = v1.halfEdge!;
    const start = h;
    let safety = 0;
    do {
      destinations.add(h.vertex.id);
      if (!h.twin) break;
      h = h.twin.next!;
      safety++;
    } while (h !== start && safety < 10);

    expect(destinations.size).toBe(3);
  });

  it('extrude then split top face produces correct topology', () => {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(10, 0, 0));
    const v3 = mesh.addVertex(new Vector3(10, 10, 0));
    const v4 = mesh.addVertex(new Vector3(0, 10, 0));

    mesh.makeFaceEdge(v1, v2);
    mesh.makeFaceEdge(v2, v3);
    mesh.makeFaceEdge(v3, v4);
    mesh.makeFaceEdge(v4, v1);

    const baseFace = mesh.faces.values().next().value!;
    const topVerts = mesh.extrudeFace(baseFace, 5.0);

    expect(mesh.faces.size).toBe(5); // 4 sides + top
    expect(topVerts.length).toBe(4);

    // Find the top face — it contains all top vertices at z=5
    const topFace = [...mesh.faces.values()].find(f => {
      const fverts = mesh.getFaceVertices(f);
      return fverts.length === 4 && fverts.every(v => Math.abs(v.position.z - 5) < 0.01);
    });
    expect(topFace).toBeTruthy();

    // Split the top face with a diagonal
    const tv = mesh.getFaceVertices(topFace!);
    mesh.makeFaceEdge(tv[0], tv[2]);
    expect(mesh.faces.size).toBe(6); // 4 sides + 2 top triangles
  });
});
