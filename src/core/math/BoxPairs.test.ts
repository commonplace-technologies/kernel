import { describe, expect, it } from 'vitest';
import { boxesOverlap, overlappingBoxPairs } from './BoxPairs';
import type { Box3 } from './CurveSurfaceSolve';

function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function box(r: () => number, size: number, flat = -1): Box3 {
    const lo: [number, number, number] = [r() * 100, r() * 100, r() * 10];
    const hi: [number, number, number] = [lo[0] + r() * size, lo[1] + r() * size, lo[2] + r() * size];
    if (flat >= 0) hi[flat] = lo[flat];
    return { lo, hi };
}

const allPairs = (a: readonly Box3[], b: readonly Box3[], pad: number) =>
    a.map((x) => b.flatMap((y, j) => (boxesOverlap(x, y, pad) ? [j] : [])));

describe('overlappingBoxPairs (the imprint broad phase)', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
        it(`gives exactly the all-pairs answer, in order (seed ${seed})`, () => {
            const r = rng(seed);
            const a = Array.from({ length: 150 }, (_, i) => box(r, 6, i % 3 === 0 ? i % 2 : -1));
            const b = Array.from({ length: 200 }, (_, i) => box(r, 6, i % 4 === 0 ? 2 : -1));
            // A ground slab under everything, and a long beam.
            b.push({ lo: [-5, -5, -1], hi: [105, 105, 0] }, { lo: [0, 50, 2], hi: [100, 51, 3] });
            for (const pad of [0, 1e-9, 0.5]) expect(overlappingBoxPairs(a, b, pad)).toEqual(allPairs(a, b, pad));
        });
    }

    it('reads boxes touching exactly within the pad, and every face square to the sweep axis', () => {
        const a: Box3[] = Array.from({ length: 20 }, (_, i) => ({ lo: [i, 0, 0], hi: [i, 1, 1] }));
        const b: Box3[] = Array.from({ length: 20 }, (_, i) => ({ lo: [i + 1e-7, 0, 0], hi: [i + 1e-7, 1, 1] }));
        expect(overlappingBoxPairs(a, b, 1e-6)).toEqual(allPairs(a, b, 1e-6));
        expect(overlappingBoxPairs(a, b, 1e-8)).toEqual(allPairs(a, b, 1e-8));
    });

    it('agrees on two thousand small boxes each side', () => {
        const r = rng(9);
        const a = Array.from({ length: 2000 }, () => box(r, 1));
        const b = Array.from({ length: 2000 }, () => box(r, 1));
        expect(overlappingBoxPairs(a, b, 0)).toEqual(allPairs(a, b, 0));
    });
});
