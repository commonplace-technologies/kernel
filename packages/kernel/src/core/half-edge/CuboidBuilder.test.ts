/**
 * ADR-007 Phase 1c — tests for `addCuboidShell` and
 * `reverseFaceWindingByComponent`.
 *
 * Covers: shell topology (8V / 12E / 6F), outward-normal orientation,
 * reversed (interior-normal) orientation, double-reversal round-trip,
 * validator compatibility, and the closed-manifold precondition.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { AABB } from './VolumeClassifier';
import { validateMesh } from './MeshValidator';
import {
    addCuboidShell,
    reverseFaceWindingByComponent,
} from './CuboidBuilder';

const unitBox: AABB = {
    min: new Vector3(0, 0, 0),
    max: new Vector3(1, 1, 1),
};

/**
 * Compute the geometric normal of a face by the right-hand rule on its
 * first two outer-loop edges. Assumes a planar face with at least 3
 * vertices.
 */
function faceNormal(face: Face): Vector3 {
    const start = face.outerLoop!;
    const a = start.vertex.position;
    const b = start.next!.vertex.position;
    const c = start.next!.next!.vertex.position;
    const e1 = new Vector3().subVectors(b, a);
    const e2 = new Vector3().subVectors(c, b);
    return new Vector3().crossVectors(e1, e2).normalize();
}

/**
 * Compute the centroid of a face (outer loop only). Used to identify
 * which of the 6 cuboid faces is which — the face whose centroid has
 * max.z is the "top" face in natural orientation, etc.
 */
function faceCentroid(face: Face): Vector3 {
    const centroid = new Vector3();
    let n = 0;
    let h: HalfEdge = face.outerLoop!;
    do {
        centroid.add(h.vertex.position);
        n++;
        h = h.next!;
    } while (h !== face.outerLoop);
    return centroid.divideScalar(n);
}

// ---------------------------------------------------------------------------
// addCuboidShell — topology and orientation
// ---------------------------------------------------------------------------

describe('addCuboidShell — topology', () => {
    it('produces an 8V / 12E / 6F closed manifold on an empty mesh', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);

        expect(faces.length).toBe(6);
        expect(mesh.vertices.size).toBe(8);
        // 24 half-edges = 12 directed edges × 2 twins.
        expect(mesh.halfEdges.size).toBe(24);
        expect(mesh.faces.size).toBe(6);
    });

    it('validates clean on the default validator rules', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('preserves existing mesh content', () => {
        const mesh = new HalfEdgeMesh();
        // Build a standalone rectangle far from unitBox so it doesn't
        // collide with the cuboid construction.
        const v1 = mesh.addVertex(new Vector3(100, 100, 100));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(101, 100, 100));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(101, 101, 100));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(100, 101, 100));
        mesh.makeFaceEdge(v4, v1);
        const existingFaceId = [...mesh.faces.keys()][0];

        const newFaces = addCuboidShell(mesh, unitBox);

        expect(mesh.faces.has(existingFaceId)).toBe(true);
        expect(newFaces.map((f) => f.id)).not.toContain(existingFaceId);
        expect(mesh.faces.size).toBe(7); // 1 existing + 6 cuboid
    });

    it('throws on a degenerate AABB', () => {
        const mesh = new HalfEdgeMesh();
        const degenerate: AABB = {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 0, 1), // max.y == min.y
        };
        expect(() => addCuboidShell(mesh, degenerate)).toThrow();
    });
});

describe('addCuboidShell — natural (outward) orientation', () => {
    it('every face normal points outward from the cuboid interior', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);
        const interior = new Vector3(0.5, 0.5, 0.5);

        for (const f of faces) {
            const n = faceNormal(f);
            const centroid = faceCentroid(f);
            const outward = new Vector3().subVectors(centroid, interior).normalize();
            // Dot > 0 means the normal points in the same hemisphere
            // as the outward direction from the cuboid interior.
            expect(n.dot(outward)).toBeGreaterThan(0.5);
        }
    });

    it('matches each face to its expected axis-aligned normal', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);

        // Tag each face by its axis-normal signature.
        const byDir = new Map<string, Face>();
        for (const f of faces) {
            const n = faceNormal(f);
            const rounded = [
                Math.round(n.x),
                Math.round(n.y),
                Math.round(n.z),
            ].join(',');
            byDir.set(rounded, f);
        }

        // All six axis-aligned outward normals must be present.
        expect(byDir.has('1,0,0')).toBe(true);
        expect(byDir.has('-1,0,0')).toBe(true);
        expect(byDir.has('0,1,0')).toBe(true);
        expect(byDir.has('0,-1,0')).toBe(true);
        expect(byDir.has('0,0,1')).toBe(true);
        expect(byDir.has('0,0,-1')).toBe(true);
    });
});

describe('addCuboidShell — reversed (interior) orientation', () => {
    it('flips every face normal inward when reverseWinding: true', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox, { reverseWinding: true });
        const interior = new Vector3(0.5, 0.5, 0.5);

        for (const f of faces) {
            const n = faceNormal(f);
            const centroid = faceCentroid(f);
            const outward = new Vector3().subVectors(centroid, interior).normalize();
            // Dot < 0 means the normal points toward the interior.
            expect(n.dot(outward)).toBeLessThan(-0.5);
        }
    });

    it('keeps the mesh valid after reversal', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox, { reverseWinding: true });
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('preserves topology counts (8V / 24HE / 6F) after reversal', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, unitBox, { reverseWinding: true });
        expect(mesh.vertices.size).toBe(8);
        expect(mesh.halfEdges.size).toBe(24);
        expect(mesh.faces.size).toBe(6);
    });
});

// ---------------------------------------------------------------------------
// reverseFaceWindingByComponent — direct invocation
// ---------------------------------------------------------------------------

describe('reverseFaceWindingByComponent', () => {
    it('flips every face normal of a standalone cuboid', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);

        const normalsBefore = faces.map(faceNormal);
        reverseFaceWindingByComponent(faces);
        const normalsAfter = faces.map(faceNormal);

        for (let i = 0; i < faces.length; i++) {
            // Each new normal should be the negation of the old.
            expect(normalsAfter[i].x).toBeCloseTo(-normalsBefore[i].x, 9);
            expect(normalsAfter[i].y).toBeCloseTo(-normalsBefore[i].y, 9);
            expect(normalsAfter[i].z).toBeCloseTo(-normalsBefore[i].z, 9);
        }
    });

    it('round-trips — applying twice restores original normals', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);

        const before = faces.map(faceNormal);
        reverseFaceWindingByComponent(faces);
        reverseFaceWindingByComponent(faces);
        const after = faces.map(faceNormal);

        for (let i = 0; i < faces.length; i++) {
            expect(after[i].x).toBeCloseTo(before[i].x, 9);
            expect(after[i].y).toBeCloseTo(before[i].y, 9);
            expect(after[i].z).toBeCloseTo(before[i].z, 9);
        }
    });

    it('keeps the mesh valid after a round-trip', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);
        reverseFaceWindingByComponent(faces);
        reverseFaceWindingByComponent(faces);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('throws when the face set is not a closed manifold', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);
        // Passing only 5 of 6 faces — the 6th's twins lie outside the subset.
        const partial = faces.slice(0, 5);
        expect(() => reverseFaceWindingByComponent(partial)).toThrow();
    });

    it('does not mutate the mesh on a failed precondition check', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, unitBox);
        const normalsBefore = faces.map(faceNormal);

        // Partial subset → throws before any mutation.
        expect(() => reverseFaceWindingByComponent(faces.slice(0, 3))).toThrow();

        const normalsAfter = faces.map(faceNormal);
        for (let i = 0; i < faces.length; i++) {
            expect(normalsAfter[i].x).toBeCloseTo(normalsBefore[i].x, 9);
            expect(normalsAfter[i].y).toBeCloseTo(normalsBefore[i].y, 9);
            expect(normalsAfter[i].z).toBeCloseTo(normalsBefore[i].z, 9);
        }
    });

    it('handles two disjoint cuboids reversed independently', () => {
        const mesh = new HalfEdgeMesh();
        const cuboidA = addCuboidShell(mesh, unitBox);
        const cuboidB = addCuboidShell(mesh, {
            min: new Vector3(10, 10, 10),
            max: new Vector3(11, 11, 11),
        });

        const normalsA_before = cuboidA.map(faceNormal);
        reverseFaceWindingByComponent(cuboidA);

        // A's normals flipped, B's unchanged.
        for (let i = 0; i < cuboidA.length; i++) {
            const after = faceNormal(cuboidA[i]);
            expect(after.x).toBeCloseTo(-normalsA_before[i].x, 9);
        }
        // B still has outward normals pointing away from its interior.
        const interiorB = new Vector3(10.5, 10.5, 10.5);
        for (const f of cuboidB) {
            const n = faceNormal(f);
            const c = faceCentroid(f);
            const outward = new Vector3().subVectors(c, interiorB).normalize();
            expect(n.dot(outward)).toBeGreaterThan(0.5);
        }
    });
});
