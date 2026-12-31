import { describe, expect, it } from 'vitest';
import earcutUpstream from 'earcut';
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

describe('earcut (counted copy of earcut 3.0.2)', () => {
    it('gives upstream earcut\'s triangles, triangle for triangle', () => {
        for (let seed = 1; seed <= 300; seed++) {
            const r = rng(seed);
            const n = 3 + Math.floor(r() * (seed % 3 === 0 ? 400 : 40));
            const data = star(n, r, 0, 0, 10);
            const holes: number[] = [];
            const nh = Math.floor(r() * 3);
            for (let h = 0; h < nh; h++) {
                holes.push(data.length / 2);
                data.push(...star(3 + Math.floor(r() * 12), r, (r() - 0.5) * 2, (r() - 0.5) * 2, 0.5).reverse());
            }
            // Snap some points onto a grid: duplicates and collinear runs take earcut's later passes.
            if (seed % 5 === 0) for (let i = 0; i < data.length; i++) data[i] = Math.round(data[i] * 2) / 2;
            expect(earcut(data, holes.length ? holes : undefined), `seed ${seed}`).toEqual(earcutUpstream(data, holes.length ? holes : undefined));
        }
    });

    it('takes a 3D coordinate list as upstream does', () => {
        const data = [0, 0, 5, 1, 0, 5, 1, 1, 5, 0, 1, 5];
        expect(earcut(data, undefined, 3)).toEqual(earcutUpstream(data, undefined, 3));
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
