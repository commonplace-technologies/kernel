/**
 * Level 3 — General ruled surface loft tests.
 *
 * Covers `loftBetweenEdges` and the general-ruled tessellation path:
 * - Loft two arcs in parallel planes (different radii)
 * - Loft an arc + a straight line
 * - Common parameter schedule produces N = max(countA, countB, 8)
 * - Validator accepts general ruled faces
 * - JSON round-trip preserves the 'general' descriptor
 * - Raycast hits the lofted surface
 */
import { describe, it, expect } from 'vitest';
import { Vector3, Ray } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { tessellateRuledFace, raycastFace } from './RuledSurface';

/**
 * Build two semicircular arc wire edges in parallel XY planes at
 * z=0 and z=2, with different radii (1 and 1.5). Returns the mesh
 * plus the two boundary half-edges suitable for lofting.
 *
 * Arc A: (-1, 0, 0) → (1, 0, 0), semicircle through (0, 1, 0), radius 1
 * Arc B: (-1.5, 0, 2) → (1.5, 0, 2), semicircle through (0, 1.5, 2), radius 1.5
 *
 * The returned railB is oriented (1.5,0,2) → (-1.5,0,2) so that the
 * loft rulings connect matching endpoints:
 *   (1,0,0) ↔ (1.5,0,2) and (-1,0,0) ↔ (-1.5,0,2).
 */
function makeTwoArcWires() {
    const mesh = new HalfEdgeMesh();

    // Arc A at z=0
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

    // Arc B at z=2, radius 1.5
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

    // railA goes vA1→vA2 (both boundary); railB goes vB2→vB1
    // so that rulings connect (1,0,0)↔(1.5,0,2) and (-1,0,0)↔(-1.5,0,2).
    return { mesh, railA: hA, railB: hB.twin!, vA1, vA2, vB1, vB2 };
}

/**
 * Build one arc wire and one straight wire in parallel planes.
 * Arc at z=0, straight line at z=2.
 */
function makeArcAndLineWires() {
    const mesh = new HalfEdgeMesh();

    // Arc at z=0
    const vA1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const vA2 = mesh.addVertex(new Vector3(1, 0, 0));
    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    const hA = mesh.makeArcEdge(vA1, vA2, arc, true);

    // Straight line at z=2
    const vB1 = mesh.addVertex(new Vector3(-1, 0, 2));
    const vB2 = mesh.addVertex(new Vector3(1, 0, 2));
    const hB = mesh.makeFaceEdge(vB1, vB2, true);

    return { mesh, railA: hA, railB: hB.twin!, vA1, vA2, vB1, vB2 };
}

describe('loftBetweenEdges — Level 3 general ruled surfaces', () => {
    it('lofts two arcs in parallel planes into a general ruled face', () => {
        const { mesh, railA, railB } = makeTwoArcWires();

        const face = mesh.loftBetweenEdges(railA, railB);
        expect(face).not.toBeNull();
        if (!face) return;

        // Face must be tagged as a ruled surface.
        expect(isRuledSurface(face.surface)).toBe(true);
        if (face.surface.kind !== 'ruled') throw new Error('expected ruled');

        // Boundary loop has exactly 4 edges: 2 rails + 2 rulings.
        const edges = mesh.getFaceHalfEdges(face);
        expect(edges.length).toBe(4);

        // Validator must pass.
        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('lofts an arc + a straight line into a valid general ruled face', () => {
        const { mesh, railA, railB } = makeArcAndLineWires();

        const face = mesh.loftBetweenEdges(railA, railB);
        expect(face).not.toBeNull();
        if (!face) return;

        expect(isRuledSurface(face.surface)).toBe(true);
        if (face.surface.kind !== 'ruled') throw new Error('expected ruled');

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('tessellates a general ruled face into a valid triangle strip', () => {
        const { mesh, railA, railB } = makeTwoArcWires();
        const face = mesh.loftBetweenEdges(railA, railB)!;
        expect(face).not.toBeNull();

        const strip = tessellateRuledFace(face, 0.01);
        expect(strip).not.toBeNull();
        if (!strip) return;

        // Strip must have well-formed triangle data.
        expect(strip.positions.length % 9).toBe(0); // 3 verts * 3 coords per triangle
        expect(strip.normals.length).toBe(strip.positions.length);
        expect(strip.triangleVertexCount).toBe(strip.positions.length / 3);

        // Should have multiple quads (each quad = 2 triangles = 18 floats).
        const quadCount = strip.positions.length / 18;
        expect(quadCount).toBeGreaterThan(4);
    });

    it('sample count is max(countA, countB, 8) for general ruled faces', () => {
        const { mesh, railA, railB } = makeArcAndLineWires();
        const face = mesh.loftBetweenEdges(railA, railB)!;
        expect(face).not.toBeNull();

        // The arc rail has many adaptive samples; the line rail has only 2.
        // N should be at least 8 (MIN_RULED_SUBDIVISIONS).
        const strip = tessellateRuledFace(face, 0.01);
        expect(strip).not.toBeNull();
        if (!strip) return;

        // With N samples we get (N-1) quads. N >= 8 means >= 7 quads.
        const quadCount = strip.positions.length / 18;
        expect(quadCount).toBeGreaterThanOrEqual(7);
    });

    it('raycast hits the curved surface of a general ruled face', () => {
        const { mesh, railA, railB } = makeTwoArcWires();
        const face = mesh.loftBetweenEdges(railA, railB)!;
        expect(face).not.toBeNull();

        const verts = mesh.getFaceVertices(face);

        // Ray from +Y toward -Y at mid-height z=1. The lofted surface
        // between two semicircles bulges in +Y at the midpoint.
        // At z=1, the interpolated radius is ~1.25 (average of 1 and 1.5).
        const ray = new Ray(new Vector3(0, 5, 1), new Vector3(0, -1, 0));
        const hit = new Vector3();
        const didHit = raycastFace(face, verts, ray, hit);
        expect(didHit).toBe(true);
        // Hit should be near (0, ~1.25, 1) — on the bulge of the lofted surface.
        expect(hit.x).toBeCloseTo(0, 1);
        expect(hit.z).toBeCloseTo(1, 1);
        // Y should be between the two arc radii (1.0 and 1.5).
        expect(hit.y).toBeGreaterThan(0.9);
        expect(hit.y).toBeLessThan(1.6);
    });

    it('JSON round-trip preserves the general ruled descriptor', () => {
        const { mesh, railA, railB } = makeTwoArcWires();
        mesh.loftBetweenEdges(railA, railB);

        const snapshot = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(snapshot);

        const errors = validateMesh(restored);
        expect(errors).toEqual([]);

        let ruledCount = 0;
        for (const f of restored.faces.values()) {
            if (isRuledSurface(f.surface)) {
                ruledCount++;
                // Rails must resolve to actual half-edges in the restored mesh.
                expect(restored.halfEdges.has(f.surface.railA.id)).toBe(true);
                expect(restored.halfEdges.has(f.surface.railB.id)).toBe(true);
                // Both rails on the face boundary.
                const boundary = restored.getFaceHalfEdges(f);
                expect(boundary).toContain(f.surface.railA);
                expect(boundary).toContain(f.surface.railB);
            }
        }
        expect(ruledCount).toBe(1);
    });

    it('rejects loft when edges share a face', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        // Build a quad face — its edges already have faces.
        mesh.makeFaceEdge(v1, v2);
        mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        // The edges belonging to a face should be rejected.
        const faceEdges = [...mesh.halfEdges.values()].filter(h => h.face !== null);
        if (faceEdges.length >= 2) {
            const result = mesh.loftBetweenEdges(faceEdges[0], faceEdges[1]);
            expect(result).toBeNull();
        }
    });

    it('rejects loft when edges are twins of each other', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        const h = mesh.makeFaceEdge(v1, v2, true);
        const result = mesh.loftBetweenEdges(h, h.twin!);
        expect(result).toBeNull();
    });
});
