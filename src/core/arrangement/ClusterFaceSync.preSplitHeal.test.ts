/**
 * ADR-080 Phase 2 cluster sync — the heal section heals only what the
 * change stranded (found 2026-10-04 with the Rectangle-on-a-solid-edge
 * defect).
 *
 * The heal section mirrors an erase: removing a chord footed on a
 * boundary T-split point leaves that point a degree-2 collinear
 * pass-through, and reconcile merges its two boundary edges back
 * (`mergeCollinearEdges`). It used to heal EVERY such point on the
 * cluster's boundary, including ones that were pass-throughs before the
 * change. A drawing tool makes those on purpose: the Rectangle tool
 * resolves all four corners first, splitting the box's edges, and only
 * then draws. The first routed side healed the other corners away, and
 * the next side drew from a deleted vertex (`corrupt-vertex-rotation`
 * in a box turned about Z). Now a point that was already a pass-through
 * at adoption is not the sync's to heal; an erase still heals the feet
 * of the chord it removes.
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { eraseEdges } from '../controller/EraseController';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';

/** Draw asserting the gesture ROUTED (never reached legacy). */
function drawRouted(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] {
    const spy = vi.spyOn(legacyRoute, 'draw');
    try {
        const chain = sketchDrawSegment(mesh, v1, v2);
        expect(spy, 'gesture fell back to legacy').not.toHaveBeenCalled();
        return chain;
    } finally {
        spy.mockRestore();
    }
}

const P = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);

describe('ADR-080 cluster sync: a pre-split boundary point is not healed by a change that did not strand it', () => {
    it('a chord across a box top keeps a point split onto another top edge beforehand', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 2, 1) });
        const kept = resolveDrawVertex(mesh, P(1, 0, 1)); // a T-split point, degree 2
        const a = resolveDrawVertex(mesh, P(0, 1, 1));
        const b = resolveDrawVertex(mesh, P(2, 1, 1));
        drawRouted(mesh, a, b);
        expect(mesh.vertices.has(kept.id)).toBe(true);
        expect(mesh.vertices.size).toBe(11);
        expect(mesh.faces.size).toBe(7);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('erasing that chord heals its own feet and leaves the other point', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 2, 1) });
        const kept = resolveDrawVertex(mesh, P(1, 0, 1));
        const a = resolveDrawVertex(mesh, P(0, 1, 1));
        const b = resolveDrawVertex(mesh, P(2, 1, 1));
        const chain = drawRouted(mesh, a, b);
        const result = eraseEdges(mesh, new Set([chain[0].id]));
        expect(result.facesMerged).toBe(1);
        expect(mesh.vertices.has(a.id)).toBe(false);
        expect(mesh.vertices.has(b.id)).toBe(false);
        expect(mesh.vertices.has(kept.id)).toBe(true);
        expect(mesh.vertices.size).toBe(9);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a side drawn along a box edge keeps the corner split onto the next edge (the Rectangle tool\'s order)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: P(0, 0, 0), max: P(2, 2, 2) });
        // Corners on the y = 2 face: up the upright edge, then along the top.
        const vs = [P(2, 2, 0.5), P(2, 2, 2), P(0.8, 2, 2), P(0.8, 2, 0.5)].map((p) => resolveDrawVertex(mesh, p));
        sketchDrawSegment(mesh, vs[0], vs[1]);
        drawRouted(mesh, vs[1], vs[2]); // along the top edge, ending on its split point
        for (const v of vs) expect(mesh.vertices.has(v.id)).toBe(true);
        sketchDrawSegment(mesh, vs[2], vs[3]);
        sketchDrawSegment(mesh, vs[3], vs[0]);
        expect(mesh.faces.size).toBe(7);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});
