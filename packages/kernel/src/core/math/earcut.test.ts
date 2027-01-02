import { describe, expect, it } from 'vitest';
import { earcut } from './earcut';
import { WorkTooLarge } from '../WorkBudget';

/** A small deterministic generator (mulberry32), so a failure names its seed. */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function star(n: number, r: () => number, cx = 0, cy = 0, scale = 1): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n;
        const rad = scale * (0.5 + r());
        out.push(cx + rad * Math.cos(a), cy + rad * Math.sin(a));
    }
    return out;
}

/** npm earcut 3.0.2's triangles for `cases()`, as `digest` reads them: taken from the package when the copy was made. */
const UPSTREAM_DIGEST = 'd01389a3';

describe('earcut (counted copy of earcut 3.0.2)', () => {
    /** The cases below, in one list: 300 random rings (some with holes, some snapped to a grid), and one ring in 3D. */
    function cases(): { data: number[]; holes?: number[]; dim?: number }[] {
        const out: { data: number[]; holes?: number[]; dim?: number }[] = [];
        for (let seed = 1; seed <= 300; seed++) {
            const r = rng(seed);
            const n = 3 + Math.floor(r() * (seed % 3 === 0 ? 400 : 40));
            const data = star(n, r, 0, 0, 10);
            const holes: number[] = [];
            const nh = Math.floor(r() * 3);
            for (let h = 0; h < nh; h++) {
                holes.push(data.length / 2);
                for (const x of star(3 + Math.floor(r() * 12), r, (r() - 0.5) * 2, (r() - 0.5) * 2, 0.5).reverse()) data.push(x);
            }
            // Snap some points onto a grid: duplicates and collinear runs take earcut's later passes.
            if (seed % 5 === 0) for (let i = 0; i < data.length; i++) data[i] = Math.round(data[i] * 2) / 2;
            out.push({ data, holes: holes.length ? holes : undefined });
        }
        out.push({ data: [0, 0, 5, 1, 0, 5, 1, 1, 5, 0, 1, 5], dim: 3 });
        return out;
    }

    /** FNV-1a over every index of every case's triangles, in order, with each case's length. */
    function digest(tri: (c: { data: number[]; holes?: number[]; dim?: number }) => number[]): string {
        let h = 0x811c9dc5;
        const mix = (x: number) => { h = Math.imul(h ^ (x >>> 0), 0x01000193) >>> 0; };
        for (const c of cases()) { const t = tri(c); mix(t.length); for (const i of t) mix(i); }
        return h.toString(16);
    }

    it('gives upstream earcut 3.0.2\'s triangles, triangle for triangle', () => {
        // The digest of npm earcut 3.0.2's triangles for the same cases, taken when the copy was made.
        expect(digest((c) => earcut(c.data, c.holes, c.dim))).toBe(UPSTREAM_DIGEST);
    });

    it('triangulates a smooth 200,000-point ring and a 10,000-point ring of jittered radii inside their budgets', () => {
        const smooth: number[] = [];
        for (let i = 0; i < 200_000; i++) {
            const a = (2 * Math.PI * i) / 200_000;
            smooth.push(Math.cos(a) * (1 + 0.01 * Math.sin(40 * a)), Math.sin(a) * (1 + 0.01 * Math.sin(40 * a)));
        }
        expect(earcut(smooth).length).toBe(3 * (200_000 - 2));
        expect(earcut(star(10_000, rng(7), 0, 0, 100)).length).toBe(3 * (10_000 - 2));
    });

    it('stops a tangled ring that would take earcut\'s quadratic last resort with WorkTooLarge', () => {
        // A ring that crosses itself everywhere: points on a circle, visited in a scrambled order.
        const n = 20_000;
        const r = rng(11);
        const order = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5);
        const data: number[] = [];
        for (const i of order) data.push(Math.cos((2 * Math.PI * i) / n), Math.sin((2 * Math.PI * i) / n));
        const t = performance.now();
        expect(() => earcut(data)).toThrow(WorkTooLarge);
        expect(performance.now() - t).toBeLessThan(20_000);
    });
});
