/**
 * A grid surface closed round on itself without saying so (a revolved
 * B-spline whose first and last `u` columns are one curve: ABC 00069433)
 * has its seam on the domain's edge. A point a hair before `u1` is nearest
 * the coarse sample at `u0` (the same point as `u1`), and the search from
 * there was clamped at `u0`: it read the point 4e-4 off a surface it lies
 * on, and the face × face curve there had no chart.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import fixture from './CurveSurfaceSolve.closedGrid.fixture.json';
import { faceSurfaceFromJSON, type FaceSurfaceJSON } from '../half-edge/FaceSurface';
import { gridSurfaceEval, projectToGrid } from './GridSurface';

describe('projection onto a grid surface closed round its domain edge', () => {
    it('finds a point just before u1 on the surface', () => {
        const s = faceSurfaceFromJSON({ kind: 'trimmed-patch', patch: fixture.patch, reversed: false } as unknown as FaceSurfaceJSON, new Map());
        if (s.kind !== 'trimmed-patch') throw new Error(`read as ${s.kind}`);
        const S = gridSurfaceEval(s.patch);
        const p = new Vector3(...fixture.point);
        // The point is on the surface at the march's (u, v).
        expect(S.point(fixture.uv[0], fixture.uv[1]).distanceTo(p)).toBeLessThan(1e-15);
        const q = projectToGrid(s.patch, p);
        expect(q.dist).toBeLessThan(1e-12);
        expect(Math.abs(q.u - fixture.uv[0])).toBeLessThan(1e-6);
    });
});
