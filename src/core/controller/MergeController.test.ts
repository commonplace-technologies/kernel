/**
 * Tests for MergeController's ADR-002 ruled-face guard.
 *
 * `mergeCoplanarFaces` walks every edge that separates two faces and
 * compares their normals via `getFaceNormal`. Before the ADR-002 guard,
 * `getFaceNormal` would call `computePathNormal` on a ruled face's four
 * topological corners and return the chord-plane normal — which would
 * happily compare equal to a neighboring planar face's true normal
 * when the chord plane happens to align. Killing the shared edge would
 * then merge the two faces, corrupting the ruled surface descriptor's
 * rail membership invariant.
 *
 * The guard makes `getFaceNormal` return null for any ruled face, which
 * propagates through `areFacesCoplanar` and short-circuits the merge.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { validateMesh } from '../half-edge/MeshValidator';
import { MergeController } from './MergeController';
import { threadEveryWire } from '../half-edge/VertexRing.testutil';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/** Build a half-disk digon extruded straight up by 1 unit. */
function makeExtrudedHalfDisk(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    let digon: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digon = f;
            break;
        }
    }
    if (!digon) throw new Error('digon not formed');
    mesh.extrudeFace(digon, 1);
    return mesh;
}

describe('MergeController — ADR-002 ruled-face guard', () => {
    it('does not merge a ruled face with any neighbor', () => {
        const mesh = makeExtrudedHalfDisk();

        // Sanity: validator passes; ruled face exists.
        expect(validateMesh(mesh)).toEqual([]);
        let ruledCount = 0;
        for (const f of mesh.faces.values()) {
            if (isRuledSurface(f.surface)) ruledCount++;
        }
        expect(ruledCount).toBe(2); // ADR-003: arc side + chord side

        const beforeFaces = mesh.faces.size;
        const beforeEdges = mesh.halfEdges.size;

        const merger = new MergeController(mesh);
        merger.mergeCoplanarFaces();

        // No faces or edges removed — both ruled faces are locked away
        // from coplanar merging, and the planar caps around them are
        // not coplanar with each other.
        expect(mesh.faces.size).toBe(beforeFaces);
        expect(mesh.halfEdges.size).toBe(beforeEdges);

        // Both ruled faces are still ruled (descriptors not corrupted).
        ruledCount = 0;
        for (const f of mesh.faces.values()) {
            if (isRuledSurface(f.surface)) ruledCount++;
        }
        expect(ruledCount).toBe(2);

        // And the mesh still validates clean (rail membership intact).
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('still merges genuinely coplanar planar faces (regression)', () => {
        // Build a unit square in the XY plane, then split it diagonally
        // (a → c) into two coplanar triangles. The two triangles share
        // the diagonal edge and are by construction coplanar — running
        // mergeCoplanarFaces should kill the diagonal and restore the
        // single quad.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0));
        const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(1, 1, 0));
        const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(d, a);
        // Sanity: one quad face exists.
        expect(mesh.faces.size).toBe(1);

        // Split it across the diagonal — produces two triangles.
        mesh.makeFaceEdge(a, c);
        expect(mesh.faces.size).toBe(2);

        new MergeController(mesh).mergeCoplanarFaces();

        // The two coplanar triangles should fuse back into one face.
        expect(mesh.faces.size).toBe(1);
    });
});

describe('MergeController.mergeCollinearEdges — a corrupt vertex rotation', () => {
    it('returns when the rotation walk never comes back to the vertex\'s own half-edge', () => {
        // Three wires at `v`, whose rotation is a closed cycle of three,
        // and `v.halfEdge` pointed at a half-edge that leads INTO that
        // cycle without being on it (a rho). The degree count only needs
        // "exactly two", so it stops at the third edge; it used to walk
        // the cycle for ever (found 2026-10-02: seed 63971438 of the
        // ADR-080 3D fuzz, once the erase healed wire endpoints).
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(0, 0, 0));
        const ends = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(0, 1, 0)].map((p) => mesh.addVertex(p));
        for (const end of ends) sketchDrawSegment(mesh, v, end);
        const [stray] = sketchDrawSegment(mesh, 
            mesh.addVertex(new Vector3(5, 5, 0)), mesh.addVertex(new Vector3(6, 5, 0)),
        );
        threadEveryWire(mesh); // ADR-109 phase 4: free wires threaded, as the sabotage expects
        const onCycle = v.halfEdge!;
        stray.twin!.next = onCycle;
        writeRingFromThreading([stray.twin!]); // ADR-109: the stored ring too
        v.halfEdge = stray;

        const before = mesh.vertices.size;
        new MergeController(mesh).mergeCollinearEdges(new Set([v.id]));
        expect(mesh.vertices.size).toBe(before);
    });
});
