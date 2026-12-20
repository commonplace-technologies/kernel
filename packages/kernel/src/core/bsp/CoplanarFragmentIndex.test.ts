import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { PlaneProjection } from './CoplanarFragmentIndex';

/** A deterministic generator, so a failure names the same triangles every run. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

const tri = (pts: [number, number][]): BspPolygon => ({
    vertices: pts.map(([x, y]) => new Vector3(x, y, 0)),
    normal: new Vector3(0, 0, 1),
});

/** Triangles scattered over a 10 × 10 square, some large, some slivers, some sharing corners. */
function scatter(seed: number, n: number): BspPolygon[] {
    const r = rng(seed);
    const out: BspPolygon[] = [];
    for (let i = 0; i < n; i++) {
        const cx = r() * 10;
        const cy = r() * 10;
        const s = i % 7 === 0 ? 4 : 0.6;
        out.push(tri([[cx, cy], [cx + r() * s, cy + (r() - 0.5) * s], [cx + (r() - 0.5) * s, cy + r() * s]]));
    }
    // A tiling of a strip: edge-adjacent pairs, which must not overlap.
    for (let k = 0; k < 20; k++) {
        out.push(tri([[k * 0.5, 11], [k * 0.5 + 0.5, 11], [k * 0.5, 11.5]]));
        out.push(tri([[k * 0.5 + 0.5, 11], [k * 0.5 + 0.5, 11.5], [k * 0.5, 11.5]]));
    }
    return out;
}

describe('coplanar fragment grid', () => {
    it('gives every fragment that overlaps the query, in ascending order', () => {
        for (const seed of [1, 2, 3]) {
            const frags = scatter(seed, 300);
            const plane = new PlaneProjection('z');
            const grid = plane.grid(frags);
            for (const q of frags) {
                const cands = grid.candidates(q);
                expect([...cands].sort((a, b) => a - b)).toEqual(cands);
                const brute = frags.flatMap((f, i) => (plane.overlap(q, f) ? [i] : []));
                const set = new Set(cands);
                for (const i of brute) expect(set.has(i), `seed ${seed}: fragment ${i} missed`).toBe(true);
            }
        }
    });

    it('edge-adjacent triangles do not overlap; a triangle overlaps itself', () => {
        const plane = new PlaneProjection('z');
        const a = tri([[0, 0], [1, 0], [0, 1]]);
        const b = tri([[1, 0], [1, 1], [0, 1]]);
        expect(plane.overlap(a, b)).toBe(false);
        expect(plane.overlap(a, a)).toBe(true);
    });
});
