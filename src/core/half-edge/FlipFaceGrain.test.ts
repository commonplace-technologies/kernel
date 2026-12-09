/**
 * ADR-004 Phase 1 — Flip Grain tests.
 *
 * Covers: swap semantics, round-trip (flip twice → original), ineligible
 * faces skipped, planar-quad skipped, non-face IDs skipped, JSON
 * round-trip preserves the flipped descriptor, and `flippedFaceCount`
 * accuracy.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { flipFaceGrain } from './FlipFaceGrain';

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

/** Build a single planar quad face (ruled descriptor, per ADR-003). */
function makeQuad(): { mesh: HalfEdgeMesh; quad: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);

    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    const quad = faces[0];
    expect(mesh.getFaceHalfEdges(quad).length).toBe(4);
    return { mesh, quad };
}

/** Build a single triangle face (non-quad — ineligible). */
function makeTri(): { mesh: HalfEdgeMesh; tri: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v3, v1);

    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    return { mesh, tri: faces[0] };
}

/** Build a pentagon (5 edges) — ineligible n-gon. */
function makePentagon(): { mesh: HalfEdgeMesh; pent: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1.5, 0.5, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(1, 1, 0));
    const { vertex: v5 } = mesh.makeEdgeVertex(v4, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v5, v1);

    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    expect(mesh.getFaceHalfEdges(faces[0]).length).toBe(5);
    return { mesh, pent: faces[0] };
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('flipFaceGrain', () => {
    it('swaps rail assignment on a ruled quad', () => {
        const { mesh, quad } = makeQuad();
        expect(isRuledSurface(quad.surface)).toBe(true);
        if (!isRuledSurface(quad.surface)) return;

        const edges = mesh.getFaceHalfEdges(quad);
        const originalRailA = quad.surface.railA;
        const originalRailB = quad.surface.railB;

        // Sanity: originals are an opposite pair on the outer loop
        const idxA = edges.indexOf(originalRailA);
        const idxB = edges.indexOf(originalRailB);
        expect(idxA).toBeGreaterThanOrEqual(0);
        expect(idxB).toBeGreaterThanOrEqual(0);
        expect((idxA + 2) % 4).toBe(idxB);

        const result = flipFaceGrain(mesh, new Set([quad.id]));
        expect(result.flippedFaceCount).toBe(1);

        // After flip: railA/railB should be the *other* opposite pair
        expect(isRuledSurface(quad.surface)).toBe(true);
        if (!isRuledSurface(quad.surface)) return;
        const newRailA = quad.surface.railA;
        const newRailB = quad.surface.railB;
        expect(newRailA).not.toBe(originalRailA);
        expect(newRailB).not.toBe(originalRailB);
        expect(newRailA).not.toBe(originalRailB);
        expect(newRailB).not.toBe(originalRailA);

        // The new rails are the former rulings (the other two edges).
        const newIdxA = edges.indexOf(newRailA);
        const newIdxB = edges.indexOf(newRailB);
        expect(newIdxA).toBeGreaterThanOrEqual(0);
        expect(newIdxB).toBeGreaterThanOrEqual(0);
        expect((newIdxA + 2) % 4).toBe(newIdxB);
        // And they come from the opposite parity of the loop
        expect(newIdxA % 2).not.toBe(idxA % 2);

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('flipping twice returns to the original rail assignment', () => {
        const { mesh, quad } = makeQuad();
        if (!isRuledSurface(quad.surface)) throw new Error('setup');
        const originalA = quad.surface.railA;
        const originalB = quad.surface.railB;

        flipFaceGrain(mesh, new Set([quad.id]));
        flipFaceGrain(mesh, new Set([quad.id]));

        expect(isRuledSurface(quad.surface)).toBe(true);
        if (!isRuledSurface(quad.surface)) return;
        expect(quad.surface.railA).toBe(originalA);
        expect(quad.surface.railB).toBe(originalB);
    });

    it('non-quad faces are skipped (triangle)', () => {
        const { mesh, tri } = makeTri();
        const before = JSON.stringify(mesh.toJSON());
        const result = flipFaceGrain(mesh, new Set([tri.id]));
        expect(result.flippedFaceCount).toBe(0);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('non-quad faces are skipped (n-gon)', () => {
        const { mesh, pent } = makePentagon();
        const result = flipFaceGrain(mesh, new Set([pent.id]));
        expect(result.flippedFaceCount).toBe(0);
    });

    it('planar-descriptor quads are skipped (not auto-promoted)', () => {
        // Simulate pre-ADR-003 JSON: a quad with `surface.kind === 'planar'`.
        // We force this by overwriting the descriptor after construction.
        const { mesh, quad } = makeQuad();
        quad.surface = { kind: 'planar' };

        const result = flipFaceGrain(mesh, new Set([quad.id]));
        expect(result.flippedFaceCount).toBe(0);
        // Still planar — we didn't auto-promote
        expect(quad.surface.kind).toBe('planar');
    });

    it('non-face IDs in the selection are silently skipped', () => {
        const { mesh, quad } = makeQuad();
        // Pick some non-face IDs: a half-edge id and a vertex id.
        const someEdgeId = [...mesh.halfEdges.keys()][0];
        const someVertexId = [...mesh.vertices.keys()][0];
        const bogusId = 'does-not-exist-anywhere';

        const selection = new Set([someEdgeId, someVertexId, bogusId, quad.id]);
        const result = flipFaceGrain(mesh, selection);
        // Only the quad flips; the other three IDs are ignored.
        expect(result.flippedFaceCount).toBe(1);
    });

    it('flippedFaceCount matches the number of eligible faces', () => {
        // Build two independent quads
        const mesh = new HalfEdgeMesh();

        const a1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(1, 0, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(1, 1, 0));
        const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(a4, a1);

        const b1 = mesh.addVertex(new Vector3(5, 0, 0));
        const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(6, 0, 0));
        const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(6, 1, 0));
        const { vertex: b4 } = mesh.makeEdgeVertex(b3, new Vector3(5, 1, 0));
        mesh.makeFaceEdge(b4, b1);

        const faces = [...mesh.faces.values()];
        expect(faces.length).toBe(2);

        // Also add a triangle that should be skipped
        const t1 = mesh.addVertex(new Vector3(0, 5, 0));
        const { vertex: t2 } = mesh.makeEdgeVertex(t1, new Vector3(1, 5, 0));
        const { vertex: t3 } = mesh.makeEdgeVertex(t2, new Vector3(0, 6, 0));
        mesh.makeFaceEdge(t3, t1);

        const allFaces = [...mesh.faces.values()];
        expect(allFaces.length).toBe(3);

        const selection = new Set(allFaces.map(f => f.id));
        const result = flipFaceGrain(mesh, selection);
        expect(result.flippedFaceCount).toBe(2); // two quads, tri skipped
    });

    it('empty selection is a no-op', () => {
        const { mesh } = makeQuad();
        const result = flipFaceGrain(mesh, new Set());
        expect(result.flippedFaceCount).toBe(0);
    });

    it('JSON round-trip preserves the flipped rail assignment', () => {
        const { mesh, quad } = makeQuad();
        if (!isRuledSurface(quad.surface)) throw new Error('setup');
        const originalA = quad.surface.railA.id;
        const originalB = quad.surface.railB.id;

        flipFaceGrain(mesh, new Set([quad.id]));
        if (!isRuledSurface(quad.surface)) throw new Error('post-flip');
        const flippedAId = quad.surface.railA.id;
        const flippedBId = quad.surface.railB.id;

        // Confirm we actually swapped before round-tripping
        expect(flippedAId).not.toBe(originalA);
        expect(flippedBId).not.toBe(originalB);

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        expect(validateMesh(restored)).toEqual([]);

        const restoredQuad = restored.faces.get(quad.id);
        expect(restoredQuad).toBeDefined();
        if (!restoredQuad) return;
        expect(isRuledSurface(restoredQuad.surface)).toBe(true);
        if (!isRuledSurface(restoredQuad.surface)) return;
        expect(restoredQuad.surface.railA.id).toBe(flippedAId);
        expect(restoredQuad.surface.railB.id).toBe(flippedBId);
    });
});
