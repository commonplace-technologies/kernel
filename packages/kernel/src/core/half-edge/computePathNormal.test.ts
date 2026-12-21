/**
 * Regression tests pinning the semantics of `HalfEdgeMesh.computePathNormal`.
 *
 * The investigation found: the function returns the
 * area-weighted best-fit plane normal via Newell's method. For planar
 * inputs this is exact; for non-planar (twisted ruled quads, warped
 * n-gons) it's an aggregate, NOT a surface-normal-at-a-point sample.
 *
 * Callers that want surface-normal-at-a-point semantics must filter
 * ruled faces themselves — `MergeController.getFaceNormal` is the
 * canonical precedent.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('HalfEdgeMesh.computePathNormal', () => {
    it('returns the exact plane normal for a planar quad (CCW in XY plane → +Z)', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));

        const n = mesh.computePathNormal([v0, v1, v2, v3]);
        expect(n.x).toBeCloseTo(0, 12);
        expect(n.y).toBeCloseTo(0, 12);
        expect(n.z).toBeCloseTo(1, 12);
    });

    it('returns the exact plane normal for a planar triangle (CCW in XY → +Z)', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(0, 1, 0));

        const n = mesh.computePathNormal([v0, v1, v2]);
        expect(n.x).toBeCloseTo(0, 12);
        expect(n.y).toBeCloseTo(0, 12);
        expect(n.z).toBeCloseTo(1, 12);
    });

    it('returns a finite unit vector for a significantly-twisted ruled quad', () => {
        // Twisted ruled quad:
        //   rail A (z=0): (0,0,0) → (1,0,0)
        //   rail B (z=1): (0,1,1) → (1,-1,1)
        // Parameterization: S(u, v) = (u, v*(1-2u), v).
        // The surface normal varies substantially across (u, v) — e.g. at
        // (0.5, 0.5) it's ≈ (-0.71, -0.71, 0), at (0.25, 0.5) it's
        // ≈ (0.67, -0.67, 0.33). Newell's method aggregates these into a
        // single "best-fit plane" normal.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, -1, 1));
        const v3 = mesh.addVertex(new Vector3(0, 1, 1));

        const n = mesh.computePathNormal([v0, v1, v2, v3]);
        // Must be finite, non-zero, and unit-length (normalized).
        expect(Number.isFinite(n.x)).toBe(true);
        expect(Number.isFinite(n.y)).toBe(true);
        expect(Number.isFinite(n.z)).toBe(true);
        expect(n.length()).toBeCloseTo(1, 6);
        // For this specific symmetric-twist quad, Newell's result is
        // (-1, -1, 0)/√2 — verified analytically in an earlier
        // investigation. Pin the expected direction so a future refactor
        // that changes the aggregation semantics fails loudly here.
        expect(n.x).toBeCloseTo(-Math.SQRT1_2, 6);
        expect(n.y).toBeCloseTo(-Math.SQRT1_2, 6);
        expect(n.z).toBeCloseTo(0, 6);
    });

    it('returns the zero vector for degenerate input (< 3 vertices)', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));

        const n = mesh.computePathNormal([v0, v1]);
        expect(n.x).toBe(0);
        expect(n.y).toBe(0);
        expect(n.z).toBe(0);
    });

    it('returns the zero vector for collinear vertices (vanishing signed area)', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(2, 0, 0));

        const n = mesh.computePathNormal([v0, v1, v2]);
        expect(n.length()).toBeLessThan(1e-6);
    });

    it('reverses sign when vertex order is reversed (orientation-sensitive)', () => {
        // CCW in XY → +Z; CW in XY → -Z. Callers depend on this
        // orientation convention for "drag along the normal" semantics.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 1, 0));
        const v3 = mesh.addVertex(new Vector3(0, 1, 0));

        const nCCW = mesh.computePathNormal([v0, v1, v2, v3]);
        const nCW = mesh.computePathNormal([v0, v3, v2, v1]);

        expect(nCCW.z).toBeCloseTo(1, 12);
        expect(nCW.z).toBeCloseTo(-1, 12);
    });
});
