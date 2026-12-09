/**
 * Phase C — Developability validator tests.
 *
 * Verifies the Shelden eq. VI.5 developability condition:
 * [α̇, β, β̇] = 0 iff the ruled surface is developable.
 *
 * Tests all four canonical developable forms:
 * 1. Planar → developable
 * 2. Cylindrical (Level 1 parallel) → developable
 * 3. Conical (Level 2a converging) → developable
 * 4. General ruled with coplanar normals → developable
 *
 * Plus the critical counter-example:
 * 5. General ruled with skew rails → NOT developable
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { validateMesh } from '../half-edge/MeshValidator';
import { analyzeDevelopability, isDevelopable } from './Developability';

// ─────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────

// makeUnitQuad removed — quads are now ruled per ADR-003.
// Tests that need a planar face use a triangle instead.

/** Half-disk digon → extrude → cylindrical side face (Level 1). */
function makeCylindricalFace() {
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
        if (mesh.getFaceHalfEdges(f).length === 2) { digonFace = f; break; }
    }
    mesh.extrudeFace(digonFace!, 2.0);
    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            return { mesh, face: f };
        }
    }
    throw new Error('no cylindrical face');
}

/** Half-disk digon → tapered extrude → conical side face (Level 2a). */
function makeConicalFace() {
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
        if (mesh.getFaceHalfEdges(f).length === 2) { digonFace = f; break; }
    }
    mesh.extrudeFace(digonFace!, 2.0, undefined, 0.5);
    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            return { mesh, face: f };
        }
    }
    throw new Error('no conical face');
}

/**
 * Loft two semicircular arcs in parallel XY planes with the same
 * normal direction. The arcs have different radii (1 and 1.5) but
 * both have normals along +Z. The resulting surface has rulings that
 * converge proportionally — this should be developable because the
 * ruling directions vary smoothly in a way that keeps [α̇, β, β̇] = 0.
 *
 * Specifically: two coaxial arcs in parallel planes with the same
 * center axis produce a conical-like surface that is developable.
 */
function makeDevelopableGeneralRuled() {
    const mesh = new HalfEdgeMesh();
    const vA1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const vA2 = mesh.addVertex(new Vector3(1, 0, 0));
    const arcA: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hA = mesh.makeArcEdge(vA1, vA2, arcA, true);

    const vB1 = mesh.addVertex(new Vector3(-1.5, 0, 2));
    const vB2 = mesh.addVertex(new Vector3(1.5, 0, 2));
    const arcB: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 2),
        normal: new Vector3(0, 0, 1),
        radius: 1.5,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hB = mesh.makeArcEdge(vB1, vB2, arcB, true);

    const face = mesh.loftBetweenEdges(hA, hB.twin!);
    expect(face).not.toBeNull();
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, face: face! };
}

/**
 * Loft two arcs with SKEW normals — one in XY plane (normal +Z),
 * one rotated so its normal is tilted. This creates a twisted ruled
 * surface that is NOT developable: the rulings rotate out of the
 * tangent plane, making [α̇, β, β̇] ≠ 0.
 */
function makeNonDevelopableGeneralRuled() {
    const mesh = new HalfEdgeMesh();

    // Arc A: semicircle in XY plane at z=0, normal = +Z
    const vA1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const vA2 = mesh.addVertex(new Vector3(1, 0, 0));
    const arcA: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hA = mesh.makeArcEdge(vA1, vA2, arcA, true);

    // Arc B: semicircle at z=2 but rotated 90° — it lies in the XZ
    // plane instead of XY. This creates a twist between the two rails.
    // Endpoints: (-1, 2, 0) to (1, 2, 0) with the arc bulging in +Z.
    const vB1 = mesh.addVertex(new Vector3(-1, 2, 0));
    const vB2 = mesh.addVertex(new Vector3(1, 2, 0));
    const arcB: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 2, 0),
        normal: new Vector3(0, -1, 0),  // arc plane is XZ at y=2
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hB = mesh.makeArcEdge(vB1, vB2, arcB, true);

    const face = mesh.loftBetweenEdges(hA, hB.twin!);
    expect(face).not.toBeNull();
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, face: face! };
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('analyzeDevelopability', () => {
    it('planar face is developable', () => {
        // Use a triangle (3-sided) which is guaranteed {kind: 'planar'}.
        // Quads are now {kind: 'ruled'} per ADR-003.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const face = [...mesh.faces.values()][0];
        const result = analyzeDevelopability(face);
        expect(result.isDevelopable).toBe(true);
        expect(result.maxDeviation).toBe(0);
        expect(result.samples).toEqual([]);
    });

    it('cylindrical face (Level 1) is developable', () => {
        const { face } = makeCylindricalFace();
        const result = analyzeDevelopability(face);
        expect(result.isDevelopable).toBe(true);
        expect(result.maxDeviation).toBe(0);
    });

    it('conical face (Level 2a) is developable', () => {
        const { face } = makeConicalFace();
        const result = analyzeDevelopability(face);
        expect(result.isDevelopable).toBe(true);
        expect(result.maxDeviation).toBe(0);
    });

    it('coaxial arcs loft is developable (classifies as converging)', () => {
        const { face } = makeDevelopableGeneralRuled();
        const result = analyzeDevelopability(face, 1e-3, 16);
        expect(result.isDevelopable).toBe(true);
        // Coaxial arcs with different radii are geometrically conical
        // (converging), so the analysis short-circuits without sampling.
        expect(result.maxDeviation).toBe(0);
    });

    it('general ruled face with skew arcs is NOT developable', () => {
        const { face } = makeNonDevelopableGeneralRuled();
        const result = analyzeDevelopability(face, 1e-4, 16);
        expect(result.isDevelopable).toBe(false);
        expect(result.maxDeviation).toBeGreaterThan(1e-4);
        expect(result.samples.length).toBeGreaterThan(0);
    });
});

describe('isDevelopable convenience', () => {
    it('returns true for cylindrical face', () => {
        const { face } = makeCylindricalFace();
        expect(isDevelopable(face)).toBe(true);
    });

    it('returns false for twisted general ruled face', () => {
        const { face } = makeNonDevelopableGeneralRuled();
        expect(isDevelopable(face)).toBe(false);
    });
});

describe('developability samples', () => {
    it('coaxial arcs short-circuit as converging (no samples computed)', () => {
        const { face } = makeDevelopableGeneralRuled();
        const result = analyzeDevelopability(face, 1e-3, 16);
        // Geometrically converging, so no samples are computed.
        expect(result.samples).toEqual([]);
        expect(result.isDevelopable).toBe(true);
    });

    it('at least one sample significantly non-zero for twisted face', () => {
        const { face } = makeNonDevelopableGeneralRuled();
        const result = analyzeDevelopability(face, 1e-4, 16);
        const maxAbs = Math.max(...result.samples.map(Math.abs));
        expect(maxAbs).toBeGreaterThan(0.01);
    });
});
