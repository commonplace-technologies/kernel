/**
 * ADR-078 PR2 — honest frame-inset (`offsetFace`).
 *
 * Frame inset (Shift-offset) used a per-edge flip guard that catches the
 * convex over-inset case but MISSES global self-overlap on non-convex
 * faces (a "bowtie inner cap"), and it
 * silently treated arc edges as chords. This suite pins:
 *
 *  - the GLOBAL self-intersection detector catches a figure-eight that
 *    has no single reversed edge (the gap the per-edge check left);
 *  - `maxSafeFrameInset` reports a sane largest-safe inset on a square;
 *  - `offsetFace` rejects an arc-edged face with a "straight edges"
 *    warning and leaves the mesh unchanged;
 *  - `offsetFace` rejects a too-large non-convex inset (null + warning);
 *  - the convex happy path still works (regression).
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import {
    offsetFace,
    frameInsetSelfIntersects,
    maxSafeFrameInset,
} from './CurvedSurfaceBuilders';
import { computeFrameInsetPositions, frameInsetIsInvalid } from './FrameInsetMath';

const Z = new Vector3(0, 0, 1);

function squareFace(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(2, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(2, 2, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 2, 0));
    mesh.makeFaceEdge(v3, v0);
    return { mesh, face: [...mesh.faces.values()][0] };
}

/** A concave "L" hexagon in the z=0 plane (CCW). */
function lShapeFace(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const pts = [
        new Vector3(0, 0, 0),
        new Vector3(4, 0, 0),
        new Vector3(4, 1, 0),
        new Vector3(1, 1, 0),
        new Vector3(1, 4, 0),
        new Vector3(0, 4, 0),
    ];
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) {
        prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    }
    mesh.makeFaceEdge(prev, v0);
    return { mesh, face: [...mesh.faces.values()][0] };
}

describe('frameInsetSelfIntersects — global detector', () => {
    it('flags a figure-eight (bowtie) with NO single reversed edge', () => {
        // Order the square corners so two non-adjacent edges cross:
        // (0,0)->(1,1)->(1,0)->(0,1)->close. Edges (0,0)-(1,1) and
        // (1,0)-(0,1) intersect. The per-edge flip test (vs an original
        // polygon) would not see this — it is a pure global overlap.
        const bow = [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0),
            new Vector3(1, 0, 0),
            new Vector3(0, 1, 0),
        ];
        expect(frameInsetSelfIntersects(bow, Z)).toBe(true);
    });

    it('passes a simple convex square', () => {
        const sq = [
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(1, 1, 0),
            new Vector3(0, 1, 0),
        ];
        expect(frameInsetSelfIntersects(sq, Z)).toBe(false);
    });
});

describe('maxSafeFrameInset', () => {
    it('a 2×2 square insets safely up to ~1 (half-width)', () => {
        const sq = [
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 2, 0),
            new Vector3(0, 2, 0),
        ];
        const safe = maxSafeFrameInset(sq, Z, 5); // request way too big
        expect(safe).toBeGreaterThan(0.9);
        expect(safe).toBeLessThan(1.05);
    });
});

describe('an inset that collapses the face is invalid (verb soak 2026-11-25)', () => {
    // A 0.5 × 1 rectangle inset by half its width: the inner face is a
    // segment, which the validator refuses as a zero-area face. The flip
    // test let it through (a collapsed edge is not reversed).
    const rect = [new Vector3(0, 0, 0), new Vector3(0.5, 0, 0), new Vector3(0.5, 1, 0), new Vector3(0, 1, 0)];

    it('flags the inset to half the width, and allows one just short of it', () => {
        expect(frameInsetIsInvalid(rect, computeFrameInsetPositions(rect, Z, 0.25), Z)).toBe(true);
        expect(frameInsetIsInvalid(rect, computeFrameInsetPositions(rect, Z, 0.249), Z)).toBe(false);
    });

    it('maxSafeFrameInset stops short of the collapse', () => {
        const safe = maxSafeFrameInset(rect, Z, 0.25);
        expect(safe).toBeLessThan(0.25);
        expect(safe).toBeGreaterThan(0.2499);
    });
});

describe('offsetFace — honest rejection (ADR-078 PR2)', () => {
    it('convex happy path still works', () => {
        const { mesh, face } = squareFace();
        const result = offsetFace(mesh, face, 0.3);
        expect(result).not.toBeNull();
        expect(mesh.faces.size).toBe(5); // inner cap + 4 frame quads
    });

    it('rejects an arc-edged face with a "straight edges" warning, mesh unchanged', () => {
        const { mesh, face } = squareFace();
        // Tag one outer half-edge with an arc curve so the straight-edge
        // gate fires (geometry need not be a real arc for the gate).
        const he = mesh.getFaceHalfEdges(face, 'outer')[0];
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(1, -1, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        he.curve = arc;
        let warning = '';
        mesh.onWarning = (m: string) => { warning = m; };
        const before = mesh.faces.size;

        const result = offsetFace(mesh, face, 0.3);
        expect(result).toBeNull();
        expect(warning.toLowerCase()).toContain('straight edges');
        expect(mesh.faces.size).toBe(before);
    });

    it('rejects a too-large non-convex inset (null + warning), mesh unchanged', () => {
        const { mesh, face } = lShapeFace();
        let warning = '';
        mesh.onWarning = (m: string) => { warning = m; };
        const before = mesh.faces.size;

        // 1.5 exceeds the L's 1-unit arm width — the inset self-overlaps.
        const result = offsetFace(mesh, face, 1.5);
        expect(result).toBeNull();
        expect(warning.toLowerCase()).toContain('self-intersect');
        expect(mesh.faces.size).toBe(before);
    });

    it('a small non-convex inset within the arm width still works', () => {
        const { mesh, face } = lShapeFace();
        const result = offsetFace(mesh, face, 0.25);
        expect(result).not.toBeNull();
    });
});
