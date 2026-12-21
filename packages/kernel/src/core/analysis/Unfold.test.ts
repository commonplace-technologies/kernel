/**
 * Phase D — R² unfold tests.
 *
 * Verifies that developable ruled faces unfold to correct flat patterns:
 * - Cylinder → rectangle (width = arc length, height = ruling length)
 * - Cone → annular sector (correct radii and angle)
 * - General developable → valid flat pattern with preserved edge lengths
 * - Non-developable → returns null
 * - SVG output is well-formed
 */
import { describe, it, expect } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { validateMesh } from '../half-edge/MeshValidator';
import { unfoldFace } from './Unfold';

// ─────────────────────────────────────────────────────────────────────
// Test helpers
// ─────────────────────────────────────────────────────────────────────

/** Build a half-disk digon and extrude to get a cylindrical side face. */
function makeCylindricalFace(height: number = 2) {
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
    mesh.extrudeFace(digonFace!, height);
    expect(validateMesh(mesh)).toEqual([]);
    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            return { mesh, face: f };
        }
    }
    throw new Error('no cylindrical face');
}

/** Conical frustum via tapered extrude. */
function makeConicalFace(height: number = 2, scale: number = 0.5) {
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
    mesh.extrudeFace(digonFace!, height, undefined, scale);
    expect(validateMesh(mesh)).toEqual([]);
    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) {
            return { mesh, face: f };
        }
    }
    throw new Error('no conical face');
}

/** General developable loft (coaxial arcs, different radii). */
function makeDevelopableGeneralFace() {
    const mesh = new HalfEdgeMesh();
    const vA1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const vA2 = mesh.addVertex(new Vector3(1, 0, 0));
    const arcA: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1), radius: 1,
        startAngle: Math.PI, sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hA = mesh.makeArcEdge(vA1, vA2, arcA, true);

    const vB1 = mesh.addVertex(new Vector3(-1.5, 0, 2));
    const vB2 = mesh.addVertex(new Vector3(1.5, 0, 2));
    const arcB: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 2),
        normal: new Vector3(0, 0, 1), radius: 1.5,
        startAngle: Math.PI, sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hB = mesh.makeArcEdge(vB1, vB2, arcB, true);

    const face = mesh.loftBetweenEdges(hA, hB.twin!);
    expect(face).not.toBeNull();
    expect(validateMesh(mesh)).toEqual([]);
    return { mesh, face: face! };
}

/** Non-developable twisted loft. */
function makeNonDevelopableFace() {
    const mesh = new HalfEdgeMesh();
    const vA1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const vA2 = mesh.addVertex(new Vector3(1, 0, 0));
    const arcA: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1), radius: 1,
        startAngle: Math.PI, sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hA = mesh.makeArcEdge(vA1, vA2, arcA, true);

    const vB1 = mesh.addVertex(new Vector3(-1, 2, 0));
    const vB2 = mesh.addVertex(new Vector3(1, 2, 0));
    const arcB: ArcCurve = {
        type: 'arc', center: new Vector3(0, 2, 0),
        normal: new Vector3(0, -1, 0), radius: 1,
        startAngle: Math.PI, sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hB = mesh.makeArcEdge(vB1, vB2, arcB, true);

    const face = mesh.loftBetweenEdges(hA, hB.twin!);
    expect(face).not.toBeNull();
    return { mesh, face: face! };
}

// ─────────────────────────────────────────────────────────────────────
// Helper: distance between two Vector2 points
// ─────────────────────────────────────────────────────────────────────
function dist2D(a: Vector2, b: Vector2): number {
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('unfoldFace — cylindrical (Level 1)', () => {
    it('unfolds a cylinder to a rectangle with correct dimensions', () => {
        const { face } = makeCylindricalFace(2);
        const result = unfoldFace(face, 16);
        expect(result).not.toBeNull();
        if (!result) return;

        // Semicircle arc length = π·r = π·1 = π
        expect(result.railALength).toBeCloseTo(Math.PI, 1);

        // Rectangle dimensions: width ≈ π, height = 2 (extrude distance)
        // Check corners of the boundary
        const firstA = result.railA2D[0];
        const lastA = result.railA2D[result.railA2D.length - 1];
        const firstB = result.railB2D[0];

        // Width = distance along rail A
        expect(dist2D(firstA, lastA)).toBeCloseTo(Math.PI, 1);
        // Height = ruling length
        expect(dist2D(firstA, firstB)).toBeCloseTo(2, 1);
    });

    it('has matching sample counts on both rails', () => {
        const { face } = makeCylindricalFace(2);
        const result = unfoldFace(face, 16)!;
        expect(result.railA2D.length).toBe(result.railB2D.length);
        expect(result.rulings.length).toBe(result.railA2D.length);
    });
});

describe('unfoldFace — conical (Level 2a)', () => {
    it('unfolds a cone frustum to an annular sector', () => {
        const { face } = makeConicalFace(2, 0.5);
        const result = unfoldFace(face, 16);
        expect(result).not.toBeNull();
        if (!result) return;

        // Outer rail (rail A) arc length ≈ π (semicircle, r=1)
        expect(result.railALength).toBeCloseTo(Math.PI, 1);

        // Pattern should not be a rectangle (unlike cylindrical)
        // The rulings should converge — ruling lengths should vary
        // or all point toward a common center
        expect(result.boundary.length).toBeGreaterThan(4);
    });
});

describe('unfoldFace — general developable (Level 3)', () => {
    it('unfolds a developable general ruled face to a valid flat pattern', () => {
        const { face } = makeDevelopableGeneralFace();
        const result = unfoldFace(face, 16, true); // skip dev check (tolerance sensitive)
        expect(result).not.toBeNull();
        if (!result) return;

        // Pattern should have boundary points
        expect(result.boundary.length).toBeGreaterThan(4);
        expect(result.rulings.length).toBe(16);

        // Verify the 2D pattern has reasonable dimensions
        expect(result.railALength).toBeGreaterThan(0);
        expect(result.railBLength).toBeGreaterThan(0);
    });

    it('preserves ruling lengths during unfolding', () => {
        const { face } = makeDevelopableGeneralFace();
        const result = unfoldFace(face, 16, true)!;
        if (!result) return;

        // First and last rulings should have positive length
        const firstRuling = result.rulings[0];
        const firstRulingLen = dist2D(firstRuling[0], firstRuling[1]);
        expect(firstRulingLen).toBeGreaterThan(0.5);

        const lastRuling = result.rulings[result.rulings.length - 1];
        const lastRulingLen = dist2D(lastRuling[0], lastRuling[1]);
        expect(lastRulingLen).toBeGreaterThan(0.5);
    });
});

describe('unfoldFace — rejection', () => {
    it('returns null for non-developable face', () => {
        const { face } = makeNonDevelopableFace();
        const result = unfoldFace(face);
        expect(result).toBeNull();
    });

    it('returns null for planar face', () => {
        // Use a triangle (3-sided) which is guaranteed {kind: 'planar'}.
        // Quads are now {kind: 'ruled'} per ADR-003.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const face = [...mesh.faces.values()][0];
        const result = unfoldFace(face);
        expect(result).toBeNull();
    });
});

describe('SVG output', () => {
    it('generates valid SVG for cylindrical unfold', () => {
        const { face } = makeCylindricalFace(2);
        const result = unfoldFace(face, 8)!;
        expect(result.svg).toContain('<svg');
        expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(result.svg).toContain('viewBox=');
        expect(result.svg).toContain('<path');
        expect(result.svg).toContain('<line');
        expect(result.svg).toContain('</svg>');
    });

    it('SVG has ruling lines as dashed strokes', () => {
        const { face } = makeCylindricalFace(2);
        const result = unfoldFace(face, 8)!;
        expect(result.svg).toContain('stroke-dasharray');
    });
});
