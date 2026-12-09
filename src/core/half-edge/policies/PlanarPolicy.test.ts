/**
 * ADR-043 Phase A — tests for the `planar` face-kind policy.
 *
 * Each test constructs a planar face (cuboid top, simple quad, etc.),
 * builds a `TopologyEdit`, calls `analyzeEditOnFace`, and asserts the
 * verdict + the `brokenInvariants` shape + the `resultKind`. Tests
 * are organized by the nine mutation kinds in {@link TopologyEdit}.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face, Vertex } from '../HalfEdgeMesh';
import { addCuboidShell } from '../CuboidBuilder';
import { analyzeEditOnFace } from '../FaceKindInvariantPolicy';
import { PLANAR_POLICY } from './PlanarPolicy';
import { TOLERANCES } from '../../math/KernelTolerances';

/**
 * Build a unit cuboid; return the top face (max-z) and the mesh.
 * The cuboid's faces are tagged `kind: 'ruled'` by default (ADR-003
 * — all quads are ruled). For testing the planar policy we re-tag
 * the top face to `kind: 'planar'` after construction. The geometry
 * is unchanged; only the surface descriptor flips.
 */
function makeUnitCuboidWithTop(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    // Find top face — centroid.z = 1, normal = +Z.
    let topFace: Face | null = null;
    for (const face of mesh.faces.values()) {
        const centroid = new Vector3();
        let n = 0;
        let h = face.outerLoop!;
        do {
            centroid.add(h.vertex.position);
            n++;
            h = h.next!;
        } while (h !== face.outerLoop);
        centroid.divideScalar(n);
        if (Math.abs(centroid.z - 1) < 1e-9) {
            topFace = face;
            break;
        }
    }
    if (!topFace) throw new Error('no top face found');
    // Re-tag as planar so we can exercise the PlanarPolicy dispatch.
    topFace.surface = { kind: 'planar' };
    return { mesh, top: topFace };
}

/**
 * Find the first vertex of the face's outer loop. Used as the
 * "corner vertex" target for translate tests.
 */
function firstCorner(face: Face): Vertex {
    return face.outerLoop!.vertex;
}

describe('PlanarPolicy — dispatcher metadata', () => {
    it('reports its own face kind', () => {
        expect(PLANAR_POLICY.kind).toBe('planar');
    });
});

describe('PlanarPolicy — translate-vertex', () => {
    it('permits a corner vertex translated parallel to the plane', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const corner = firstCorner(top);
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0.5, 0.5, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('planar');
    });

    it('confirms when a corner vertex is translated out of plane', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const corner = firstCorner(top);
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1.5) },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('planarity');
        expect(result.brokenInvariants[0].severity).toBe('warning');
        expect(result.brokenInvariants[0].magnitude).toBeGreaterThan(TOLERANCES.facePlanarity);
        expect(result.proposals?.length).toBeGreaterThanOrEqual(2);
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('auto-triangulate');
        expect(ids).toContain('convert-to-ruled');
        expect(result.resultKind).toBe('planar');
    });

    it('permits an out-of-plane move that stays within tolerance', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const corner = firstCorner(top);
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, TOLERANCES.facePlanarity * 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('permits when the vertex is not a corner of this face', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        // Use a vertex from the bottom face — not a corner of `top`.
        const bottomVertex = Array.from(mesh.vertices.values()).find(
            (v) => v.position.z === 0,
        )!;
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-vertex', vertex: bottomVertex, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });
});

describe('PlanarPolicy — translate-edge', () => {
    it('permits an edge translate that keeps both endpoints in plane', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const edge = top.outerLoop!;
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-edge', edge, delta: new Vector3(0.2, 0.3, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('confirms when an edge translate pushes both endpoints out of plane', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const edge = top.outerLoop!;
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('planarity');
        expect(result.brokenInvariants[0].magnitude).toBeCloseTo(0.5, 6);
    });
});

describe('PlanarPolicy — translate-face / rotate-face', () => {
    it('permits any rigid translation', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const result = analyzeEditOnFace(
            top,
            { kind: 'translate-face', face: top, delta: new Vector3(5, 10, 20) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.resultKind).toBe('planar');
    });

    it('permits any rigid rotation', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const result = analyzeEditOnFace(
            top,
            {
                kind: 'rotate-face',
                face: top,
                axis: new Vector3(1, 0, 0),
                pivot: new Vector3(0, 0, 0),
                angle: Math.PI / 4,
            },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.resultKind).toBe('planar');
    });
});

describe('PlanarPolicy — split-face-by-edge / split-face-by-loop', () => {
    it('permits a split between two coplanar corners', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const verts: Vertex[] = [];
        let h = top.outerLoop!;
        do {
            verts.push(h.vertex);
            h = h.next!;
        } while (h !== top.outerLoop);
        // Diagonally opposite corners of the 4-vertex top face.
        const result = analyzeEditOnFace(
            top,
            { kind: 'split-face-by-edge', face: top, fromV: verts[0], toV: verts[2] },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('permits split-by-loop (inner-loop hole)', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const result = analyzeEditOnFace(
            top,
            {
                kind: 'split-face-by-loop',
                face: top,
                innerLoopVertices: [],
            },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });
});

describe('PlanarPolicy — merge-faces-across-edge', () => {
    it('confirms a merge across a perpendicular cuboid edge (non-coplanar)', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        // Pick a boundary edge of `top` — its twin's face is a side
        // face whose plane is perpendicular to top's.
        const sharedEdge = top.outerLoop!;
        const result = analyzeEditOnFace(
            top,
            { kind: 'merge-faces-across-edge', edge: sharedEdge },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('planarity');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('keep-separate');
        expect(ids).toContain('merge-as-ruled');
    });
});

describe('PlanarPolicy — delete-edge / collapse-edge', () => {
    it('permits delete-edge', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const result = analyzeEditOnFace(
            top,
            { kind: 'delete-edge', edge: top.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('permits collapse-edge', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const result = analyzeEditOnFace(
            top,
            { kind: 'collapse-edge', edge: top.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });
});

describe('PlanarPolicy — userExplanation is never empty', () => {
    it('always produces a non-empty userExplanation string', () => {
        const { mesh, top } = makeUnitCuboidWithTop();
        const edits: Array<Parameters<typeof analyzeEditOnFace>[1]> = [
            { kind: 'translate-vertex', vertex: firstCorner(top), delta: new Vector3(0, 0, 0.01) },
            { kind: 'translate-edge', edge: top.outerLoop!, delta: new Vector3(0.1, 0, 0) },
            { kind: 'translate-face', face: top, delta: new Vector3(1, 0, 0) },
            { kind: 'rotate-face', face: top, axis: new Vector3(0, 0, 1), pivot: new Vector3(0, 0, 0), angle: 0.1 },
            { kind: 'delete-edge', edge: top.outerLoop! },
            { kind: 'collapse-edge', edge: top.outerLoop! },
        ];
        for (const edit of edits) {
            const result = analyzeEditOnFace(top, edit, mesh);
            expect(result.userExplanation.length).toBeGreaterThan(0);
        }
    });
});
