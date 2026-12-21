import { describe, expect, it } from 'vitest';
import { fitSurface, largestSurfaceDistance, type SurfaceFitPatch } from './surfaceFitApi';

type P = { x: number; y: number; z: number };

/** A grid patch (u, v) ↦ point over [0, 1]², `n × n` quads, counterclockwise from the side `f` faces. */
function grid(f: (u: number, v: number) => P, n: number): { points: P[]; triangles: [number, number, number][] } {
    const points: P[] = [], triangles: [number, number, number][] = [];
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) points.push(f(i / n, j / n));
    const at = (i: number, j: number) => i * (n + 1) + j;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    return { points, triangles };
}

const cylinderPatch = (r: number, bump = 0): SurfaceFitPatch => {
    const g = grid((u, v) => {
        const t = u * Math.PI, rr = r + (u === 0.5 && v === 0.5 ? bump : 0);
        return { x: rr * Math.cos(t), y: rr * Math.sin(t), z: 2 * v };
    }, 10);
    return g;
};

describe('fitSurface', () => {
    it('fits a plane and a cylinder exactly to points on them, as SurfaceDefs', () => {
        const flat = grid((u, v) => ({ x: u, y: v, z: 3 }), 4);
        const plane = fitSurface(flat, { kind: 'plane' })!;
        expect(plane.surface.kind).toBe('plane');
        expect(plane.largestDistance).toBeLessThan(1e-12);
        expect(plane.fitted).toBe(true);
        if (plane.surface.kind === 'plane') expect(plane.surface.normal[2]).toBeCloseTo(1, 12);

        const cyl = fitSurface(cylinderPatch(1.5), { kind: 'cylinder' })!;
        expect(cyl.surface.kind).toBe('cylinder');
        if (cyl.surface.kind === 'cylinder') expect(cyl.surface.radius).toBeCloseTo(1.5, 9);
        expect(cyl.largestDistance).toBeLessThan(1e-9);

        // A cone frustum's wall, radius 1 at z = 0 to 0.5 at z = 1: half-angle atan(0.5), apex at z = 2.
        const wall = grid((u, v) => { const t = u * 1.5 * Math.PI, r = 1 - 0.5 * v; return { x: r * Math.cos(t), y: r * Math.sin(t), z: v }; }, 12);
        const cone = fitSurface(wall, { kind: 'cone' })!;
        expect(cone.surface.kind).toBe('cone');
        if (cone.surface.kind === 'cone') {
            expect(cone.surface.halfAngleDegrees).toBeCloseTo(Math.atan(0.5) * 180 / Math.PI, 6);
            expect(cone.surface.apex[2]).toBeCloseTo(2, 8);
        }
        expect(cone.largestDistance).toBeLessThan(1e-9);
    });

    it('minimax holds the largest distance to half a spike that least squares mostly leaves out', () => {
        // A flat grid with one corner lifted by 1: the least-squares plane sits near the grid, a
        // corner ~1 off; the minimax plane sits halfway, every corner within 0.5.
        const g = grid((u, v) => ({ x: u, y: v, z: u === 0.5 && v === 0.5 ? 1 : 0 }), 4);
        const least = fitSurface(g, { kind: 'plane' })!;
        const most = fitSurface(g, { kind: 'plane', objective: 'minimax' })!;
        expect(least.largestDistance).toBeGreaterThan(0.9);
        expect(most.objective).toBe('minimax');
        expect(most.largestDistance).toBeLessThan(0.5 * 1.01);
        expect(most.largestDistance).toBeGreaterThanOrEqual(0.5 - 1e-9);
    });

    it('minimax halves a bumped cylinder\'s largest distance and is never worse than least squares', () => {
        const patch = cylinderPatch(1, 0.1);
        const least = fitSurface(patch, { kind: 'cylinder' })!;
        const most = fitSurface(patch, { kind: 'cylinder', objective: 'minimax' })!;
        expect(least.largestDistance).toBeGreaterThan(0.09);
        expect(most.largestDistance).toBeLessThan(0.06);
        expect(largestSurfaceDistance(most.surface, patch.points)).toBeCloseTo(most.largestDistance, 12);
        for (const kind of ['cone', 'sphere', 'torus'] as const) {
            const a = fitSurface(patch, { kind }), b = fitSurface(patch, { kind, objective: 'minimax' });
            if (a && b) expect(b.largestDistance).toBeLessThanOrEqual(a.largestDistance);
        }
    });

    it('refines from a start, returns null when the patch says nothing, and refuses bad input', () => {
        const patch = cylinderPatch(2);
        const first = fitSurface(patch, { kind: 'cylinder' })!;
        const again = fitSurface(patch, { kind: 'cylinder', start: first.surface })!;
        expect(again.largestDistance).toBeLessThan(1e-9);
        expect(fitSurface({ points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], triangles: [] }, { kind: 'plane' })).toBeNull();
        expect(fitSurface(grid((u, v) => ({ x: u, y: v, z: 0 }), 2), { kind: 'cylinder' })).toBeNull();
        expect(() => fitSurface({ points: [{ x: NaN, y: 0, z: 0 }], triangles: [] }, { kind: 'plane' })).toThrow(RangeError);
        expect(() => fitSurface({ points: [{ x: 0, y: 0, z: 0 }], triangles: [[0, 1, 2]] }, { kind: 'plane' })).toThrow(RangeError);
    });

    it('estimates without refining: close on an exact patch, never closer than least squares, a start as it is', () => {
        const exact = fitSurface(cylinderPatch(1.5), { kind: 'cylinder', objective: 'estimate' })!;
        expect(exact.objective).toBe('estimate');
        if (exact.surface.kind === 'cylinder') expect(exact.surface.radius).toBeCloseTo(1.5, 6);
        const patch = cylinderPatch(1, 0.1);
        for (const kind of ['plane', 'cylinder', 'cone'] as const) {
            const quick = fitSurface(patch, { kind, objective: 'estimate' }), least = fitSurface(patch, { kind });
            expect(!!quick).toBe(!!least);
            if (quick && least) expect(quick.rmsDistance).toBeGreaterThanOrEqual(least.rmsDistance * (1 - 1e-9));
        }
        const start = fitSurface(patch, { kind: 'cylinder' })!.surface;
        expect(fitSurface(patch, { kind: 'cylinder', objective: 'estimate', start })!.surface).toEqual(start);
    });

    it('reads a cone only where the patch reads its taper: a cylinder\'s patch says nothing about a cone', () => {
        // Least squares on a cylinder's patch walks a cone's apex off toward infinity, a hair closer each step.
        expect(fitSurface(cylinderPatch(1.5), { kind: 'cone' })).toBeNull();
        const frustum = grid((u, v) => { const t = u * Math.PI, r = 1.5 - 0.2 * v; return { x: r * Math.cos(t), y: r * Math.sin(t), z: 2 * v }; }, 10);
        const cone = fitSurface(frustum, { kind: 'cone' })!;
        expect(cone.surface.kind).toBe('cone');
        expect(cone.largestDistance).toBeLessThan(1e-6);
    });
});
