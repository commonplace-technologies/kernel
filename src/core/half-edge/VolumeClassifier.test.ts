/**
 * ADR-007 Phase 1 — tests for `VolumeClassifier`.
 *
 * Pure-math coverage plus face bounding boxes and point-in-polyhedron
 * built on top of `HalfEdgeMesh`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import {
    type AABB,
    aabbOverlap,
    faceBoundingBox,
    pointInPolyhedron,
} from './VolumeClassifier';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const unitBox: AABB = {
    min: new Vector3(0, 0, 0),
    max: new Vector3(1, 1, 1),
};

/** Build an axis-aligned rectangular face in the XY plane at z = 0. */
function makeRectFace(
    mesh: HalfEdgeMesh,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
): Face {
    const v1 = mesh.addVertex(new Vector3(x0, y0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(x1, y0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(x1, y1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(x0, y1, 0));
    mesh.makeFaceEdge(v4, v1);
    return Array.from(mesh.faces.values())[0];
}

// ---------------------------------------------------------------------------
// aabbOverlap
// ---------------------------------------------------------------------------

describe('aabbOverlap', () => {
    it('detects two overlapping boxes', () => {
        const a: AABB = { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) };
        const b: AABB = { min: new Vector3(1, 1, 1), max: new Vector3(3, 3, 3) };
        expect(aabbOverlap(a, b)).toBe(true);
    });

    it('reports containment as overlap', () => {
        const outer: AABB = { min: new Vector3(-5, -5, -5), max: new Vector3(5, 5, 5) };
        expect(aabbOverlap(outer, unitBox)).toBe(true);
        expect(aabbOverlap(unitBox, outer)).toBe(true);
    });

    it('reports face-touching (shared face) as overlap', () => {
        const right: AABB = { min: new Vector3(1, 0, 0), max: new Vector3(2, 1, 1) };
        expect(aabbOverlap(unitBox, right)).toBe(true);
    });

    it('reports corner-touching as overlap', () => {
        const corner: AABB = { min: new Vector3(1, 1, 1), max: new Vector3(2, 2, 2) };
        expect(aabbOverlap(unitBox, corner)).toBe(true);
    });

    it('rejects disjoint boxes', () => {
        const far: AABB = { min: new Vector3(10, 10, 10), max: new Vector3(11, 11, 11) };
        expect(aabbOverlap(unitBox, far)).toBe(false);
    });

    it('rejects boxes separated by more than tolerance on one axis', () => {
        const offsetX: AABB = {
            min: new Vector3(1 + 1e-3, 0, 0),
            max: new Vector3(2, 1, 1),
        };
        expect(aabbOverlap(unitBox, offsetX, 1e-6)).toBe(false);
        expect(aabbOverlap(unitBox, offsetX, 1e-2)).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// faceBoundingBox
// ---------------------------------------------------------------------------

describe('faceBoundingBox', () => {
    it('computes the AABB of a rectangular face', () => {
        const mesh = new HalfEdgeMesh();
        const face = makeRectFace(mesh, -1, -2, 3, 4);
        const box = faceBoundingBox(face)!;
        expect(box.min.toArray()).toEqual([-1, -2, 0]);
        expect(box.max.toArray()).toEqual([3, 4, 0]);
    });

    it('returns null for a face with no outer loop', () => {
        const fakeFace = {
            id: 'fake',
            outerLoop: null,
            innerLoops: [],
            surface: { kind: 'planar' as const },
        };
        expect(faceBoundingBox(fakeFace as Face)).toBeNull();
    });

    it('includes inner loops when present', () => {
        const mesh = new HalfEdgeMesh();
        const outerFace = makeRectFace(mesh, 0, 0, 10, 10);

        // Draw an inner quad entirely inside — detectFace's auto-routing
        // will convert it to an inner loop of the outer face.
        const i1 = mesh.addVertex(new Vector3(3, 3, 0));
        const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
        const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
        const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
        mesh.makeFaceEdge(i4, i1);

        expect(outerFace.innerLoops.length).toBe(1);
        // Bounding box should still match the outer extents; the inner
        // loop is contained within, so it doesn't extend the bbox.
        const box = faceBoundingBox(outerFace)!;
        expect(box.min.toArray()).toEqual([0, 0, 0]);
        expect(box.max.toArray()).toEqual([10, 10, 0]);
    });
});

// ---------------------------------------------------------------------------
// pointInPolyhedron
// ---------------------------------------------------------------------------

/**
 * Build a two-component non-convex mesh: two axis-aligned cuboids
 * placed apart in world space. Their combined bbox contains regions
 * that are outside both cuboids — the test surface for
 * `pointInPolyhedron` against non-convex topology.
 *
 *   Cuboid A: [0,2] × [0,1] × [0,1]
 *   Cuboid B: [0,1] × [3,4] × [0,1]
 *
 * The gap at y ∈ [1,3] is inside the combined bbox but outside either
 * cuboid's material. `addCuboidShell` doesn't currently support two
 * cuboids sharing a face (detectFace auto-routes and the second
 * cuboid's base can't close cleanly), so we use a gapped layout here.
 * The gap is what makes the test meaningful — a point in it should
 * classify as outside.
 */
function makeGappedPair(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, {
        min: new Vector3(0, 0, 0),
        max: new Vector3(2, 1, 1),
    });
    addCuboidShell(mesh, {
        min: new Vector3(0, 3, 0),
        max: new Vector3(1, 4, 1),
    });
    return mesh;
}

function makeUnitCubePositive(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, unitBox);
    return mesh;
}

describe('pointInPolyhedron — unit cube', () => {
    it('returns true for the cube center', () => {
        const mesh = makeUnitCubePositive();
        expect(pointInPolyhedron(new Vector3(0.5, 0.5, 0.5), mesh)).toBe(true);
    });

    it('returns true for an interior point near a face', () => {
        const mesh = makeUnitCubePositive();
        expect(pointInPolyhedron(new Vector3(0.5, 0.5, 0.01), mesh)).toBe(true);
    });

    it('returns false for a point strictly outside', () => {
        const mesh = makeUnitCubePositive();
        expect(pointInPolyhedron(new Vector3(2, 0.5, 0.5), mesh)).toBe(false);
        expect(pointInPolyhedron(new Vector3(-0.5, 0.5, 0.5), mesh)).toBe(false);
        expect(pointInPolyhedron(new Vector3(0.5, 0.5, 5), mesh)).toBe(false);
    });

    it('returns false for a point far from the mesh', () => {
        const mesh = makeUnitCubePositive();
        expect(pointInPolyhedron(new Vector3(100, 100, 100), mesh)).toBe(false);
    });

    it('returns false on an empty mesh', () => {
        const mesh = new HalfEdgeMesh();
        expect(pointInPolyhedron(new Vector3(0, 0, 0), mesh)).toBe(false);
    });
});

describe('pointInPolyhedron — two disjoint cuboids (non-convex topology)', () => {
    it('returns true inside cuboid A', () => {
        expect(pointInPolyhedron(new Vector3(1, 0.5, 0.5), makeGappedPair())).toBe(true);
    });

    it('returns true inside cuboid B', () => {
        expect(pointInPolyhedron(new Vector3(0.5, 3.5, 0.5), makeGappedPair())).toBe(true);
    });

    it('returns false in the gap between cuboids (inside bbox, outside material)', () => {
        // Gap is at y ∈ [1,3] — inside combined bbox [0,2]×[0,4]×[0,1]
        // but outside both cuboids.
        expect(pointInPolyhedron(new Vector3(0.5, 2, 0.5), makeGappedPair())).toBe(false);
    });

    it('returns false outside the combined bbox', () => {
        expect(pointInPolyhedron(new Vector3(5, 5, 5), makeGappedPair())).toBe(false);
    });
});

describe('pointInPolyhedron — translated mesh', () => {
    it('works when the mesh is far from the origin', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(1000, 2000, 3000),
            max: new Vector3(1001, 2001, 3001),
        });
        expect(pointInPolyhedron(new Vector3(1000.5, 2000.5, 3000.5), mesh)).toBe(true);
        expect(pointInPolyhedron(new Vector3(999, 2000.5, 3000.5), mesh)).toBe(false);
    });
});
