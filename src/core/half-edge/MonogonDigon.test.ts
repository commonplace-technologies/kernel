/**
 * Phase 7 — Monogon (full circle) and digon (half-disk / lens) tests
 * for the half-edge kernel.
 *
 * Verifies that the explicit constructors (makeCircleEdge for monogons
 * and makeArcEdge with allowDigon=true for digons) build correct
 * half-edge topology, single-face cycles of the right length, and
 * dense boundary tessellations consumed by the renderer.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateFaceBoundary, tessellateHalfEdge } from './EdgeTessellation';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';

describe('makeCircleEdge (monogon)', () => {
    it('creates 1 vertex, 1 edge pair, and 1 face for a unit circle', () => {
        const mesh = new HalfEdgeMesh();
        const { vertex, edge, face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            1,
            new Vector3(0, 0, 1),
        );

        expect(mesh.vertices.size).toBe(1);
        expect(mesh.halfEdges.size).toBe(2);
        expect(mesh.faces.size).toBe(1);
        expect(vertex).toBeDefined();
        expect(edge.curve).toBeDefined();
        expect(edge.curve!.type).toBe('arc');
        expect((edge.curve as ArcCurve).radius).toBeCloseTo(1, 9);
        expect((edge.curve as ArcCurve).sweepAngle).toBeCloseTo(Math.PI * 2, 9);
        expect(face.outerLoop).toBe(edge);
    });

    it('builds a length-1 self-loop face cycle', () => {
        const mesh = new HalfEdgeMesh();
        const { edge, face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            1,
            new Vector3(0, 0, 1),
        );

        const halfEdges = mesh.getFaceHalfEdges(face);
        expect(halfEdges.length).toBe(1);
        expect(halfEdges[0]).toBe(edge);
        expect(edge.next).toBe(edge);
        expect(edge.prev).toBe(edge);
    });

    it('places the start vertex on the rim, not at the center', () => {
        const mesh = new HalfEdgeMesh();
        const center = new Vector3(2, 3, 0);
        const { vertex } = mesh.makeCircleEdge(center, 1.5, new Vector3(0, 0, 1));
        expect(vertex.position.distanceTo(center)).toBeCloseTo(1.5, 9);
    });

    it('shares the same ArcCurve reference between both halves', () => {
        const mesh = new HalfEdgeMesh();
        const { edge } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            2,
            new Vector3(0, 0, 1),
        );
        expect(edge.twin).not.toBeNull();
        expect(edge.curve).toBe(edge.twin!.curve);
    });

    it('rejects non-positive radius', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            0,
            new Vector3(0, 0, 1),
        )).toThrow();
    });

    it('survives a JSON round-trip', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 2.5, new Vector3(0, 0, 1));
        const json = mesh.toJSON();

        const mesh2 = new HalfEdgeMesh();
        mesh2.fromJSON(json);

        expect(mesh2.vertices.size).toBe(1);
        expect(mesh2.halfEdges.size).toBe(2);
        expect(mesh2.faces.size).toBe(1);

        const edge = Array.from(mesh2.halfEdges.values())[0];
        expect(edge.curve).toBeDefined();
        expect((edge.curve as ArcCurve).radius).toBeCloseTo(2.5, 9);
        expect(edge.next).toBe(edge); // self-loop preserved
        expect(edge.curve).toBe(edge.twin!.curve); // shared reference
    });

    it('expands into a dense boundary polygon for triangulation', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            1,
            new Vector3(0, 0, 1),
        );

        const { points, vertexIds } = tessellateFaceBoundary(mesh, face);
        // Need plenty of samples for a recognizable disk
        expect(points.length).toBeGreaterThan(10);
        expect(vertexIds.length).toBe(points.length);

        // Exactly one tagged corner (the topological vertex), the rest
        // are synthetic arc samples.
        const tagged = vertexIds.filter(id => id !== null).length;
        expect(tagged).toBe(1);

        // Every sample lies on the unit circle
        for (const p of points) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(r).toBeGreaterThan(0.99);
            expect(r).toBeLessThan(1.01);
            expect(p.z).toBeCloseTo(0, 9);
        }
    });

    it('reports a non-zero bounding box for a circle', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 3, new Vector3(0, 0, 1));
        const bbox = mesh.getBoundingBox();
        expect(bbox).not.toBeNull();
        expect(bbox!.min.x).toBeCloseTo(-3, 5);
        expect(bbox!.max.x).toBeCloseTo(3, 5);
        expect(bbox!.min.y).toBeCloseTo(-3, 5);
        expect(bbox!.max.y).toBeCloseTo(3, 5);
    });
});

describe('makeArcEdge with allowDigon (half-disk)', () => {
    it('forms a 2-edge face when an arc is drawn over an existing wire chord', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));

        // Existing wire chord — no face yet
        mesh.makeFaceEdge(v1, v2);
        expect(mesh.faces.size).toBe(0);

        // Add the upper semicircular arc, allowing digon construction
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);

        // Should now have one digon face
        expect(mesh.faces.size).toBe(1);

        const face = Array.from(mesh.faces.values())[0];
        const halfEdges = mesh.getFaceHalfEdges(face);
        expect(halfEdges.length).toBe(2);

        // Exactly one of the boundary half-edges carries an arc curve
        const arcCount = halfEdges.filter(he => he.curve && he.curve.type === 'arc').length;
        const straightCount = halfEdges.filter(he => he.curve.type === 'line').length;
        expect(arcCount).toBe(1);
        expect(straightCount).toBe(1);
    });

    it('returns the existing edge unchanged when allowDigon is false', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        const wire = mesh.makeFaceEdge(v1, v2);

        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        // No allowDigon → must return the existing wire
        const result = mesh.makeArcEdge(v1, v2, arc);
        expect(result).toBe(wire);
        expect(mesh.faces.size).toBe(0);
        expect(mesh.halfEdges.size).toBe(2); // still just one edge pair
    });

    it('produces a tessellated dense boundary with arc samples + chord', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        mesh.makeFaceEdge(v1, v2);

        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);

        const face = Array.from(mesh.faces.values())[0];
        const { points, vertexIds } = tessellateFaceBoundary(mesh, face);
        expect(points.length).toBeGreaterThan(5);

        // Exactly two tagged corners (v1 and v2), the rest are arc samples
        const tagged = vertexIds.filter(id => id !== null);
        expect(tagged.length).toBe(2);
        const taggedSet = new Set(tagged);
        expect(taggedSet.has(v1.id)).toBe(true);
        expect(taggedSet.has(v2.id)).toBe(true);

        // Some sample should be near the apex (0, 1, 0)
        const apexHit = points.some(p => p.distanceTo(new Vector3(0, 1, 0)) < 0.05);
        expect(apexHit).toBe(true);
    });

    // Until 2026-10-15 the existing straight edge came back and no arc was
    // drawn (`ArcBesideJoiningEdge.test.ts` has the cases that make a face).
    it('beside an edge that borders a face, an arc round the face (not on its open side) is a wire, not a digon', () => {
        const mesh = new HalfEdgeMesh();
        // Build a triangle (which auto-detects a face)
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(2, 0, 0));
        const c = mesh.addVertex(new Vector3(1, 1, 0));
        mesh.makeFaceEdge(a, b);
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, a);
        expect(mesh.faces.size).toBe(1);

        // The half-circle on a–b through c: on the triangle's side of a–b,
        // round the triangle, so the region between it and a–b is not
        // outside the face.
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(1, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        const before = mesh.halfEdges.size;
        const result = mesh.makeArcEdge(a, b, arc, false, true);
        expect(result.curve.type).toBe('arc');
        expect(mesh.halfEdges.size).toBe(before + 2);
        expect(mesh.faces.size).toBe(1);
        expect(result.face).toBeNull();
        expect(result.twin!.face).toBeNull();
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('makeArcEdge with allowDigon (lens of two arcs)', () => {
    it('forms a 2-arc face when a second arc is drawn between the same vertices', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));

        // First arc — built as an ordinary wire arc edge (no face).
        const arcUpper: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arcUpper);
        expect(mesh.faces.size).toBe(0);

        // Second arc — opposite bulge, sharing the endpoints. allowDigon=true
        // should now form a lens face from the two-arc cycle.
        const arcLower: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arcLower, false, true);

        expect(mesh.faces.size).toBe(1);
        const face = Array.from(mesh.faces.values())[0];
        const halfEdges = mesh.getFaceHalfEdges(face);
        expect(halfEdges.length).toBe(2);

        // Both boundary half-edges carry arc curves
        const arcCount = halfEdges.filter(he => he.curve && he.curve.type === 'arc').length;
        expect(arcCount).toBe(2);
    });
});

describe('tessellateHalfEdge for monogons', () => {
    it('produces a closed-loop polyline for a self-loop arc edge', () => {
        const mesh = new HalfEdgeMesh();
        const { edge } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            1,
            new Vector3(0, 0, 1),
        );
        const samples = tessellateHalfEdge(edge);
        expect(samples.length).toBeGreaterThan(10);
        // First and last sample coincide (the same single vertex)
        expect(samples[0].distanceTo(samples[samples.length - 1])).toBeLessThan(1e-6);
        // All samples lie on the unit circle in z=0
        for (const p of samples) {
            const r = Math.sqrt(p.x * p.x + p.y * p.y);
            expect(r).toBeGreaterThan(0.99);
            expect(r).toBeLessThan(1.01);
        }
    });
});
