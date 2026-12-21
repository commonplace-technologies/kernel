import { describe, expect, it } from 'vitest';
import { paperFit } from '../paperFitApi';
import { paperModel } from '../../../kernel/src/core/kernelApi';

// A paper fit a person can build by hand (sheets cut from cardstock): smooth seams whose two sides
// meet, a ring of bands on a surface of revolution rather than a patchwork of small pieces, and a
// glue flap on every curved seam. Units are millimeters.

type P = { x: number; y: number; z: number };
type Mesh = { points: P[]; triangles: [number, number, number][] };

/** A sphere of radius `r`: an icosahedron subdivided `levels` times, its corners pushed onto the sphere. */
function sphere(r: number, levels: number): Mesh {
    const t = (1 + Math.sqrt(5)) / 2;
    const unit = (p: number[]): [number, number, number] => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; };
    const pts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
    let tris: [number, number, number][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    for (let l = 0; l < levels; l++) {
        const mid = new Map<string, number>(), next: [number, number, number][] = [];
        const m = (a: number, b: number): number => {
            const k = a < b ? `${a},${b}` : `${b},${a}`;
            let i = mid.get(k);
            if (i === undefined) { i = pts.length; pts.push(unit([(pts[a][0] + pts[b][0]) / 2, (pts[a][1] + pts[b][1]) / 2, (pts[a][2] + pts[b][2]) / 2])); mid.set(k, i); }
            return i;
        };
        for (const [a, b, c] of tris) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
        tris = next;
    }
    return { points: pts.map(([x, y, z]) => ({ x: r * x, y: r * y, z: r * z })), triangles: tris };
}

/** A torus, tube radius `r` round a circle of radius `R` about z, `n` × `m` quads, facing out. */
function torus(R: number, r: number, n: number, m: number): Mesh {
    const points: P[] = [], triangles: [number, number, number][] = [];
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
        const u = (2 * Math.PI * i) / n, v = (2 * Math.PI * j) / m, rho = R + r * Math.cos(v);
        points.push({ x: rho * Math.cos(u), y: rho * Math.sin(u), z: r * Math.sin(v) });
    }
    const at = (i: number, j: number): number => (j % m) * n + (i % n);
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    return { points, triangles };
}

/** A hyperbolic paraboloid z = k (x² − y²) over a square of side `s`, `n` × `n` quads. */
function saddle(s: number, k: number, n: number): Mesh {
    const points: P[] = [], triangles: [number, number, number][] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const x = s * (i / n - 0.5), y = s * (j / n - 0.5); points.push({ x, y, z: k * (x * x - y * y) }); }
    const at = (i: number, j: number): number => j * (n + 1) + i;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    return { points, triangles };
}

/** Whether a piece's surface is turned about the z axis through the origin (a plane: square to it). */
function aboutZ(surface: { kind: string; axis?: readonly number[]; origin?: readonly number[]; apex?: readonly number[]; normal?: readonly number[] }): boolean {
    const near = (x: number, y: number): boolean => Math.abs(x - y) < 1e-6;
    if (surface.kind === 'plane') return near(Math.abs(surface.normal![2]), 1);
    const at = surface.kind === 'cone' ? surface.apex! : surface.origin!;
    return near(Math.abs(surface.axis![2]), 1) && near(Math.hypot(at[0], at[1]), 0);
}

describe('paperFit builds by hand', () => {
    it('lays a sphere out as a few bands about one axis, each one face', { timeout: 60_000 }, () => {
        const fit = paperFit(sphere(50, 3), { gap: 1.5 });
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        // Grown charts gave 33 pieces (30 cones about axes of their own, many under 10 mm across).
        expect(fit.pieces.length).toBeLessThanOrEqual(8);
        expect(fit.pieces.filter((p) => p.asTriangles)).toEqual([]);
        expect(fit.pieces.every((p) => aboutZ(p.surface as Parameters<typeof aboutZ>[0]))).toBe(true);
        expect(fit.largestDistance).toBeLessThanOrEqual(1.5);
    });

    it('lays a torus out as rings of bands, and every seam gets a glue flap', { timeout: 60_000 }, () => {
        const fit = paperFit(torus(45, 15, 48, 24), { gap: 1.5 });
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        expect(fit.pieces.length).toBeLessThanOrEqual(10);
        expect(fit.pieces.filter((p) => p.asTriangles)).toEqual([]);
        expect(fit.largestDistance).toBeLessThanOrEqual(1.5);
        // The seams between bands are circles: curved on the page, each still carries its row of tabs.
        const model = paperModel(fit.model, undefined, { paper: { size: 'Letter', orientation: 'portrait' }, scale: 0.001 });
        expect(model.numbering.seams.some((s) => !s.straight)).toBe(true);
        expect(model.flaps.dropped).toEqual([]);
        expect(model.flaps.flaps.length).toBe(model.numbering.seams.length);
    });

    it('cuts the seams of a saddle where its strips meet, so their sides stand close', { timeout: 60_000 }, () => {
        const fit = paperFit(saddle(100, 0.004, 24), { gap: 1 });
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        expect(fit.pieces.length).toBeGreaterThan(1);
        // Along triangle edges the strips' seams stood up to 0.93 of the gap apart.
        expect(fit.distances.seam).toBeLessThan(0.3);
        expect(fit.largestDistance).toBeLessThanOrEqual(1);
    });
});
