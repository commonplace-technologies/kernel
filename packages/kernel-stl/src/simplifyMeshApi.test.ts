import { describe, expect, it } from 'vitest';
import { simplifyMesh } from './simplifyMeshApi';
import { paperFit } from './paperFitApi';
import type { SurfaceFitPatch } from './surfaceFitApi';

type P = { x: number; y: number; z: number };

/** A grid sheet (u, v) ↦ point over [0, 1]², `n × n` quads, counterclockwise from the side `f` faces. */
function grid(f: (u: number, v: number) => P, n: number): { points: P[]; triangles: [number, number, number][] } {
    const points: P[] = [], triangles: [number, number, number][] = [];
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) points.push(f(i / n, j / n));
    const at = (i: number, j: number) => i * (n + 1) + j;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    return { points, triangles };
}

/** A box's six sides, each an `n × n` grid, welded at equal corners: closed, with twelve sharp edges. */
function box(size: number, n: number): SurfaceFitPatch {
    const points: P[] = [], triangles: [number, number, number][] = [];
    const side = (f: (u: number, v: number) => P) => {
        const g = grid(f, n), k = points.length;
        points.push(...g.points);
        for (const t of g.triangles) triangles.push([t[0] + k, t[1] + k, t[2] + k]);
    };
    const s = size;
    side((u, v) => ({ x: v * s, y: u * s, z: 0 }));
    side((u, v) => ({ x: u * s, y: v * s, z: s }));
    side((u, v) => ({ x: u * s, y: 0, z: v * s }));
    side((u, v) => ({ x: v * s, y: s, z: u * s }));
    side((u, v) => ({ x: 0, y: v * s, z: u * s }));
    side((u, v) => ({ x: s, y: u * s, z: v * s }));
    return { points, triangles };
}

/** A sphere of radius r: an octahedron, each face split `n × n`, its corners pushed out onto the sphere. */
function sphere(r: number, n: number): SurfaceFitPatch {
    const points: P[] = [], triangles: [number, number, number][] = [];
    const corners: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
    for (const z of [1, -1]) for (let q = 0; q < 4; q++) {
        let a = corners[q], b = corners[(q + 1) % 4];
        if (z < 0) [a, b] = [b, a];
        const c: [number, number, number] = [0, 0, z];
        const k = points.length, at = (i: number, j: number) => k + (i * (i + 1)) / 2 + j;
        for (let i = 0; i <= n; i++) for (let j = 0; j <= i; j++) {
            const w = [c[0], c[1], c[2]].map((_, d) => c[d] + (a[d] - c[d]) * (i - j) / n + (b[d] - c[d]) * j / n);
            const l = Math.hypot(w[0], w[1], w[2]);
            points.push({ x: (r * w[0]) / l, y: (r * w[1]) / l, z: (r * w[2]) / l });
        }
        for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
            triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
            if (j < i) triangles.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
        }
    }
    return { points, triangles };
}

/** Sides used by one triangle only, as a count. */
function openSides(p: SurfaceFitPatch): number {
    const key = (a: P) => `${a.x},${a.y},${a.z}`, count = new Map<string, number>();
    for (const t of p.triangles) for (let k = 0; k < 3; k++) {
        const a = key(p.points[t[k]]), b = key(p.points[t[(k + 1) % 3]]), e = a < b ? `${a}|${b}` : `${b}|${a}`;
        count.set(e, (count.get(e) ?? 0) + 1);
    }
    return [...count.values()].filter((c) => c === 1).length;
}

describe('simplifyMesh', () => {
    it('takes a flat sheet down to a few triangles, its outline in place', () => {
        const flat = grid((u, v) => ({ x: 100 * u, y: 100 * v, z: 0 }), 20);
        const r = simplifyMesh(flat, { maxDeviation: 0.5, maxEdge: 200 });
        expect(r.patch.triangles.length).toBeLessThan(flat.triangles.length / 10);
        expect(r.largestDistance).toBeLessThanOrEqual(0.5);
        for (const p of r.patch.points) expect(p.z).toBe(0);
        const xs = r.patch.points.map((p) => p.x), ys = r.patch.points.map((p) => p.y);
        expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([0, 100, 0, 100]);
        expect(r.corners.length).toBe(flat.points.length);
        for (const t of r.corners) expect(t >= 0 && t < r.patch.triangles.length).toBe(true);
    });

    it('makes no edge longer than maxEdge', () => {
        const flat = grid((u, v) => ({ x: 100 * u, y: 100 * v, z: 0 }), 20);
        const r = simplifyMesh(flat, { maxDeviation: 0.5, maxEdge: 12 });
        expect(r.patch.triangles.length).toBeLessThan(flat.triangles.length);
        const d = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        for (const t of r.patch.triangles) for (let k = 0; k < 3; k++) expect(d(r.patch.points[t[k]], r.patch.points[t[(k + 1) % 3]])).toBeLessThanOrEqual(12);
    });

    it('keeps a box closed, its corners and edges sharp', () => {
        const b = box(50, 8);
        const r = simplifyMesh(b, { maxDeviation: 0.1, maxEdge: 100 });
        expect(r.patch.triangles.length).toBeLessThan(b.triangles.length / 4);
        expect(openSides(r.patch)).toBe(0);
        expect(r.largestDistance).toBeLessThanOrEqual(0.1);
        for (const x of [0, 50]) for (const y of [0, 50]) for (const z of [0, 50]) expect(r.patch.points.some((p) => p.x === x && p.y === y && p.z === z)).toBe(true);
        // Every corner of the result lies on the box.
        for (const p of r.patch.points) expect(Math.min(p.x, 50 - p.x, p.y, 50 - p.y, p.z, 50 - p.z)).toBeLessThanOrEqual(1e-9);
    });

    it('holds a sphere within maxDeviation, measured at every point', () => {
        const s = sphere(40, 16);
        const r = simplifyMesh(s, { maxDeviation: 0.4, maxEdge: 20 });
        expect(r.patch.triangles.length).toBeLessThan(s.triangles.length);
        expect(r.largestDistance).toBeGreaterThan(0);
        expect(r.largestDistance).toBeLessThanOrEqual(0.4);
        expect(openSides(r.patch)).toBe(0);
    });

    it('stops at targetTriangles', () => {
        const flat = grid((u, v) => ({ x: 100 * u, y: 100 * v, z: 0 }), 20);
        const r = simplifyMesh(flat, { maxDeviation: 0.5, maxEdge: 200, targetTriangles: 400 });
        expect(r.patch.triangles.length).toBeLessThanOrEqual(400);
        expect(r.patch.triangles.length).toBeGreaterThan(390);
    });

    it('returns the welded input where nothing collapses', () => {
        const tri: SurfaceFitPatch = { points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }], triangles: [[0, 1, 2]] };
        const r = simplifyMesh(tri, { maxDeviation: 0.1, maxEdge: 1 });
        expect(r.patch.triangles.length).toBe(1);
        expect(r.largestDistance).toBe(0);
        expect([...r.corners]).toEqual([0, 0, 0]);
    });

    it('refuses options out of range and points that are not finite', () => {
        const flat = grid((u, v) => ({ x: u, y: v, z: 0 }), 2);
        expect(() => simplifyMesh(flat, { maxDeviation: 0, maxEdge: 1 })).toThrow(RangeError);
        expect(() => simplifyMesh(flat, { maxDeviation: 0.1, maxEdge: -1 })).toThrow(RangeError);
        expect(() => simplifyMesh(flat, { maxDeviation: 0.1, maxEdge: 1, targetTriangles: 1.5 })).toThrow(RangeError);
        expect(() => simplifyMesh({ points: [{ x: NaN, y: 0, z: 0 }], triangles: [] }, { maxDeviation: 0.1, maxEdge: 1 })).toThrow(RangeError);
    });
});

describe('paperFit simplify', () => {
    it('fits a simplified copy, its pieces naming the input triangles and its distances within the gap', () => {
        const half = grid((u, v) => ({ x: 40 * Math.cos(u * Math.PI), y: 40 * Math.sin(u * Math.PI), z: 60 * v }), 24);
        const r = paperFit(half, { gap: 1, simplify: { maxDeviation: 0.1, maxEdge: 20 } });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.largestDistance).toBeLessThanOrEqual(1);
        const named = new Set([...r.pieces.flatMap((p) => p.triangles), ...(r.leftOff?.triangles ?? [])]);
        expect(named.size).toBe(half.triangles.length);
        for (const t of named) expect(t >= 0 && t < half.triangles.length).toBe(true);
        expect(r.pieces.every((p) => p.surface.kind === 'cylinder')).toBe(true);
    });

    it('refuses a simplify bound at or past the gap, or with seamCost', () => {
        const flat = grid((u, v) => ({ x: u, y: v, z: 0 }), 2);
        expect(() => paperFit(flat, { gap: 0.1, simplify: { maxDeviation: 0.1, maxEdge: 1 } })).toThrow(RangeError);
        expect(() => paperFit(flat, { gap: 0.1, seamCost: new Array(24).fill(1), simplify: { maxDeviation: 0.01, maxEdge: 1 } })).toThrow(RangeError);
    });
});
