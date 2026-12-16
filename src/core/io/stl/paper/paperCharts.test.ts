import { describe, expect, it } from 'vitest';
import { paperFit } from '../../../paperFitApi';

/** An n by n grid of quads, two triangles each, on the surface `at(u, v)`. */
const grid = (n: number, at: (u: number, v: number) => { x: number; y: number; z: number }) => {
    const points = [];
    const triangles: [number, number, number][] = [];
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) points.push(at(i / n, j / n));
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const a = i * (n + 1) + j, b = a + 1, c = a + n + 1, d = c + 1;
        triangles.push([a, c, b], [b, c, d]);
    }
    return { points, triangles };
};

// Every pair of neighboring charts on an exactly flat or exactly round mesh fits with no gap (or one
// of rounding size), so the merge order fell to the heap's layout: one chart grew a seed at a time and
// was offered to its whole border after each, about 1.3 million fits for 7,200 triangles (90 s or more).
// Equal costs now take the smaller union first, as on a scan.
describe('developableCharts on meshes that fit exactly', () => {
    it('a flat square of 7,200 triangles is one piece, quickly', { timeout: 20_000 }, () => {
        const r = paperFit(grid(60, (u, v) => ({ x: 100 * u, y: 100 * v, z: 0 })), { gap: 0.5 });
        expect(r.ok && r.pieces.length).toBe(1);
    });
    it('a cylinder wall of 7,200 triangles is one piece, quickly', { timeout: 20_000 }, () => {
        const r = paperFit(grid(60, (u, v) => ({ x: 30 * Math.cos(3 * u), y: 30 * Math.sin(3 * u), z: 100 * v })), { gap: 0.5 });
        expect(r.ok && r.pieces.length).toBe(1);
        expect(r.ok && r.pieces[0].surface.kind).toBe('cylinder');
    });
});
