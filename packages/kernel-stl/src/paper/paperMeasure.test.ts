import { describe, expect, it } from 'vitest';
import { holdToGap, largestOver, NearestTree, surfaceCellBound, triangleGap } from './paperMeasure';
import { distanceTo, type Developable } from './paperSurface';
import type { V3 } from '../stlMath';

/** A seeded uniform source (Park–Miller minimal standard), so the tests read the same points every run. */
function source(seed: number): () => number {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** The distance from p to triangle abc by dense sampling: an estimate from below. */
function sampledMax(t: ArrayLike<number>, f: (p: V3) => number, steps = 60): number {
    let most = 0;
    for (let i = 0; i <= steps; i++) for (let j = 0; i + j <= steps; j++) {
        const a = i / steps, b = j / steps, c = 1 - a - b;
        most = Math.max(most, f([0, 1, 2].map((k) => c * t[k] + a * t[3 + k] + b * t[6 + k]) as V3));
    }
    return most;
}

describe('NearestTree', () => {
    it('finds the distance to the nearest triangle, as checking every triangle does', () => {
        const r = source(7), tris: number[] = [];
        for (let i = 0; i < 400; i++) { const c = [r() * 10, r() * 10, r() * 10]; for (let k = 0; k < 3; k++) tris.push(c[0] + r(), c[1] + r(), c[2] + r()); }
        const tree = new NearestTree(tris);
        const one = Array.from({ length: 400 }, (_, i) => new NearestTree(tris.slice(9 * i, 9 * i + 9)));
        for (let q = 0; q < 200; q++) {
            const p: V3 = [r() * 12 - 1, r() * 12 - 1, r() * 12 - 1];
            expect(tree.distance(p)).toBeCloseTo(Math.min(...one.map((t) => t.distance(p))), 12);
        }
    });

    it('bounds the distance over a cell from above, flat patches included', () => {
        // A flat square in two triangles, and cells on, above and beside it.
        const square = new NearestTree([0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 0, 0, 4, 4, 0, 0, 4, 0], false, 1e-6);
        const r = source(3);
        for (let q = 0; q < 100; q++) {
            const cell = Float64Array.from({ length: 9 }, (_, i) => (i % 3 === 2 ? r() - 0.5 : r() * 6 - 1));
            const bound = square.cellBound(cell, 3);
            expect(bound + 1e-12).toBeGreaterThanOrEqual(sampledMax(cell, (p) => square.distance(p)));
        }
        // A cell across the square's diagonal, just above it: the patch, not either triangle, bounds it closely.
        const across = Float64Array.of(1, 1.5, 0.1, 2.5, 1, 0.1, 2, 3, 0.1);
        expect(square.cellBound(across, 3)).toBeCloseTo(0.1, 9);
    });

    it('bounds a cell across the folds of a curved set from above, and closely', () => {
        // A quarter of a cylinder of radius 2 in 12 × 4 quads: no flat patch, every quad folded from the next.
        const tris: number[] = [], at = (i: number, j: number): V3 => [2 * Math.cos((i * Math.PI) / 24), 2 * Math.sin((i * Math.PI) / 24), j / 2];
        for (let i = 0; i < 12; i++) for (let j = 0; j < 4; j++) tris.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
        const tree = new NearestTree(tris, false, 1e-6);
        const r = source(5);
        for (let q = 0; q < 200; q++) {
            // Cells on the true cylinder (just outside the facets), a quad or so across.
            const c = Array.from({ length: 3 }, () => { const a = (r() * 12 * Math.PI) / 24, z = r() * 2; return [2 * Math.cos(a), 2 * Math.sin(a), z]; });
            const cell = Float64Array.from(c.flat());
            expect(tree.cellBound(cell, 3) + 1e-12).toBeGreaterThanOrEqual(sampledMax(cell, (p) => tree.distance(p)));
        }
        // A cell on the cylinder astride the fold between two quads, reaching 0.1 past it either way: one triangle bounds it
        // no closer than that reach, the two laid flat by how far they stand off their mean plane (about 0.009).
        const a = Math.PI / 24, cell = Float64Array.of(2 * Math.cos(a - 0.05), 2 * Math.sin(a - 0.05), 0.6, 2 * Math.cos(a + 0.05), 2 * Math.sin(a + 0.05), 0.6, 2 * Math.cos(a), 2 * Math.sin(a), 0.8);
        expect(tree.cellBound(cell, 3)).toBeLessThan(0.02);
    });
});

describe('largestOver', () => {
    it('returns a bound never under the largest value, and within its margin of it', () => {
        const r = source(11);
        const target = new NearestTree([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 2, 1, 3, 2, 1, 2, 3, 2]);
        for (let q = 0; q < 20; q++) {
            const cells = Array.from({ length: 9 }, () => r() * 4 - 1);
            const f = (p: V3): number => target.distance(p);
            const got = largestOver(cells, f, 0.01);
            const sampled = sampledMax(cells, f, 120);
            expect(got.bound + 1e-12).toBeGreaterThanOrEqual(sampled);
            expect(got.bound - got.seen).toBeLessThanOrEqual(0.01 + 1e-12);
            expect(got.seen).toBeCloseTo(f(got.at), 12);
        }
    });

    it('settles long thin cells by splitting them across their longest side', () => {
        // Slivers 1 long and 0.004 wide, 0.01 over a plane: split in four they stay as thin, and run out of splits.
        const cells: number[] = [];
        for (let i = 0; i < 5; i++) cells.push(0, i * 0.01, 0.01, 1, i * 0.01, 0.01, 0.5, i * 0.01 + 0.004, 0.01);
        const f = (p: V3): number => Math.abs(p[2]) + 0.001 * Math.sin(3 * p[0]);
        const four = largestOver(cells, f, 2e-3, { splits: 64_000 }), two = largestOver(cells, f, 2e-3, { splits: 64_000, bisect: true });
        expect(two.bound - two.seen).toBeLessThanOrEqual(2e-3 + 1e-12);
        expect(four.bound - four.seen).toBeGreaterThan(2e-3);
        expect(two.bound + 1e-12).toBeGreaterThanOrEqual(sampledMax(cells.slice(0, 9), f, 200));
    });

    it('measures segments', () => {
        const target = new NearestTree([0, 0, 0, 10, 0, 0, 10, 0, 0], true);
        // A segment from (0, 0, 1) to (10, 0, 3): farthest at its end, 3 away.
        const got = largestOver([0, 0, 1, 10, 0, 3], (p) => target.distance(p), 1e-3, { segments: true });
        expect(got.bound).toBeGreaterThanOrEqual(3);
        expect(got.bound).toBeLessThanOrEqual(3 + 1e-3);
    });
});

describe('surfaceCellBound', () => {
    const surfaces: Developable[] = [
        { kind: 'plane', normal: [0, 0, 1], d: 0.5 },
        { kind: 'cylinder', center: [0, 0, 0], axis: [0, 0, 1], radius: 3 },
        { kind: 'cone', apex: [0, 0, -2], axis: [0, 0, 1], halfAngle: 0.5 },
    ];
    for (const s of surfaces) it(`bounds the distance to a ${s.kind} over a triangle from above, closely`, () => {
        const r = source(s.kind.length);
        for (let q = 0; q < 200; q++) {
            // Triangles near the surface, a little across: (r, θ, z) around the axis, or (x, y, z) over the plane.
            const cell = new Float64Array(9);
            const base = [r() * 6 - 3, r() * 2 * Math.PI, r() * 4];
            for (let k = 0; k < 3; k++) {
                const rad = s.kind === 'plane' ? 0 : (s.kind === 'cylinder' ? 3 : Math.tan(0.5) * (base[2] + 2)) + (r() - 0.5) * 0.6;
                const th = base[1] + (r() - 0.5) * 0.4, z = base[2] + (r() - 0.5) * 0.6;
                if (s.kind === 'plane') cell.set([base[0] + r(), base[0] + r(), 0.5 + (r() - 0.5) * 0.6], 3 * k);
                else cell.set([rad * Math.cos(th), rad * Math.sin(th), z], 3 * k);
            }
            const bound = surfaceCellBound(s, cell, 3), sampled = sampledMax(cell, (p) => distanceTo(s, p), 80);
            if (!Number.isFinite(bound)) continue;
            expect(bound + 1e-12).toBeGreaterThanOrEqual(sampled);
            // Exact on planes and cylinders; on a cone, within what its tangent plane gives up over so small a cell.
            expect(bound - sampled).toBeLessThanOrEqual(s.kind === 'cone' ? 0.05 : 1e-3);
        }
    });

    it('finds the flat side of a prism farther from the cylinder through its corners than its corners are', () => {
        // A side of a regular 8-gon prism on a cylinder of radius 100: its middle is 100 (1 − cos 22.5°) inside.
        const cyl: Developable = { kind: 'cylinder', center: [0, 0, 0], axis: [0, 0, 1], radius: 100 };
        const a: V3 = [100, 0, 0], b: V3 = [100 * Math.cos(Math.PI / 4), 100 * Math.sin(Math.PI / 4), 0], c: V3 = [b[0], b[1], 50];
        expect(distanceTo(cyl, a) + distanceTo(cyl, b) + distanceTo(cyl, c)).toBeLessThan(1e-9);
        expect(triangleGap(cyl, a, b, c, 1e-3)).toBeCloseTo(100 * (1 - Math.cos(Math.PI / 8)), 9);
    });
});

describe('holdToGap', () => {
    it('refits a cylinder that holds a prism\'s corners until it holds its sides too', () => {
        // A 24-gon prism, radius 100: its corners lie on the cylinder of radius 100, its sides up to 0.856 inside.
        const n = 24, cells: number[] = [], corners: V3[] = [];
        for (let i = 0; i < n; i++) {
            const p = (j: number, z: number): V3 => [100 * Math.cos((2 * Math.PI * j) / n), 100 * Math.sin((2 * Math.PI * j) / n), z];
            cells.push(...p(i, 0), ...p(i + 1, 0), ...p(i + 1, 10), ...p(i, 0), ...p(i + 1, 10), ...p(i, 10));
            corners.push(p(i, 0), p(i, 10));
        }
        const start: Developable = { kind: 'cylinder', center: [0, 0, 0], axis: [0, 0, 1], radius: 100 };
        const held = holdToGap(start, cells, corners, 0.5, 1e-3, 12);
        expect(held.fits).toBe(true);
        expect(held.gap).toBeLessThanOrEqual(0.5);
        // No cylinder holds it closer than half the sides' depth.
        expect(held.gap).toBeGreaterThanOrEqual(100 * (1 - Math.cos(Math.PI / n)) / 2 - 1e-3);
        expect(holdToGap(start, cells, corners, 0.3, 1e-3, 12).fits).toBe(false);
    });
});
