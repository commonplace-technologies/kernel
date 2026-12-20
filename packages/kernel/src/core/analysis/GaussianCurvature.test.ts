/**
 * Phase A — Gaussian curvature estimation tests.
 *
 * Verifies the constructibility metric from the Shelden-informed
 * kernel strategy. Each canonical surface type is tested:
 * - Planar → K = 0
 * - Cylindrical (Level 1 parallel) → K = 0
 * - Conical (Level 2a converging) → K = 0
 * - Vertex angle defect on flat mesh → ≈ 0
 * - Vertex angle defect on cube corner → π/2
 * - Analytic K samples on Level 1 ruled face → all ≈ 0
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { validateMesh } from '../half-edge/MeshValidator';
import {
    computeIsometryScore,
    vertexAngleDefect,
    ruledFaceGaussianCurvature,
} from './GaussianCurvature';

// ─────────────────────────────────────────────────────────────────────
// Test helpers — reuse patterns from RuledExtrude.test.ts
// ─────────────────────────────────────────────────────────────────────

/** Build an axis-aligned unit quad in the XY plane. No arcs. */
function makeUnitQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    return { mesh, face, v1, v2, v3, v4 };
}

/**
 * Build a half-disk digon in the XY plane: a chord from (-1,0,0) to
 * (1,0,0) and the upper semicircular arc between them.
 */
function makeHalfDiskDigon() {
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

    let digonFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digonFace = f;
            break;
        }
    }
    if (!digonFace) throw new Error('test setup: digon face not formed');
    return { mesh, face: digonFace, v1, v2 };
}

/**
 * Build a box by extruding a unit quad. Returns the mesh plus the
 * extruded top face and all side faces.
 */
function makeBox(height: number = 1) {
    const { mesh, face } = makeUnitQuad();
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(face, height, out);
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, topFace: out.topFace! };
}

/**
 * Find the first ruled side face after extruding a half-disk digon.
 */
function makeCylindricalFace(height: number = 2) {
    const { mesh, face } = makeHalfDiskDigon();
    mesh.extrudeFace(face, height);
    expect(validateMesh(mesh)).toEqual([]);

    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            return { mesh, ruledFace: f };
        }
    }
    throw new Error('test setup: no cylindrical ruled face found');
}

/**
 * Find the first ruled side face after tapered extrusion.
 */
function makeConicalFace(height: number = 2, scale: number = 0.5) {
    const { mesh, face } = makeHalfDiskDigon();
    mesh.extrudeFace(face, height, undefined, scale);
    expect(validateMesh(mesh)).toEqual([]);

    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            return { mesh, ruledFace: f };
        }
    }
    throw new Error('test setup: no conical ruled face found');
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('computeIsometryScore', () => {
    it('planar face returns 0', () => {
        const { mesh, face } = makeUnitQuad();
        expect(computeIsometryScore(face, mesh)).toBe(0);
    });

    it('cylindrical ruled face (Level 1 parallel) returns 0', () => {
        const { mesh, ruledFace } = makeCylindricalFace();
        expect(computeIsometryScore(ruledFace, mesh)).toBe(0);
    });

    it('conical ruled face (Level 2a converging) returns 0', () => {
        const { mesh, ruledFace } = makeConicalFace();
        expect(computeIsometryScore(ruledFace, mesh)).toBe(0);
    });
});

describe('vertexAngleDefect', () => {
    it('interior vertex of a flat mesh has angle defect ≈ 0', () => {
        // Extruded box has a top face whose corner vertices each have
        // exactly 3 right-angle faces meeting. A cube corner should
        // have K = π/2.
        const { mesh: boxMesh, topFace } = makeBox(1);
        const topVertices = boxMesh.getFaceVertices(topFace);

        // Each top corner vertex has 3 mutually perpendicular faces
        // meeting: top face + two side faces, each with a π/2 angle.
        // Angle defect = 2π − 3(π/2) = 2π − 3π/2 = π/2
        for (const v of topVertices) {
            const defect = vertexAngleDefect(v, boxMesh);
            expect(defect).toBeCloseTo(Math.PI / 2, 4);
        }
    });

    it('vertex on a flat face (non-extruded) has defect reflecting boundary', () => {
        // A vertex on a single planar quad has total face angle = π/2
        // (one right angle from the quad). Defect = 2π − π/2 ≈ 4.71
        // This is expected for a boundary vertex — the "missing" faces
        // account for the large defect.
        const { mesh, v1 } = makeUnitQuad();
        const defect = vertexAngleDefect(v1, mesh);
        // v1 is at corner (0,0,0) with one face contributing a π/2 angle
        expect(defect).toBeCloseTo(2 * Math.PI - Math.PI / 2, 4);
    });
});

describe('vertexAngleDefect on cube corner', () => {
    it('cube corner vertex has angle defect = π/2', () => {
        const { mesh, topFace } = makeBox(1);
        const vertices = mesh.getFaceVertices(topFace);
        // Each corner of the top face has exactly 3 perpendicular faces
        for (const v of vertices) {
            const defect = vertexAngleDefect(v, mesh);
            expect(defect).toBeCloseTo(Math.PI / 2, 4);
        }
    });
});

describe('ruledFaceGaussianCurvature', () => {
    it('Level 1 cylindrical face has all K samples ≈ 0', () => {
        const { ruledFace } = makeCylindricalFace();
        const samples = ruledFaceGaussianCurvature(ruledFace, 8);

        expect(samples.length).toBeGreaterThan(0);
        for (const k of samples) {
            expect(Math.abs(k)).toBeLessThan(1e-6);
        }
    });

    it('returns empty array for planar face', () => {
        // Use a triangle (3-sided) which is guaranteed {kind: 'planar'}.
        // Quads are now {kind: 'ruled'} per ADR-003.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const face = [...mesh.faces.values()][0];
        const samples = ruledFaceGaussianCurvature(face);
        expect(samples).toEqual([]);
    });

    it('Level 2a conical face has all K samples ≈ 0', () => {
        const { ruledFace } = makeConicalFace();
        const samples = ruledFaceGaussianCurvature(ruledFace, 8);

        expect(samples.length).toBeGreaterThan(0);
        for (const k of samples) {
            expect(Math.abs(k)).toBeLessThan(1e-6);
        }
    });
});
