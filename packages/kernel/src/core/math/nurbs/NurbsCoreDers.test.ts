/**
 * `dersBasis` against facts that do not depend on how it is computed:
 * order 0 is `basisInto`; every derivative of the basis sums to zero
 * (the functions sum to one); and order 1 matches a central difference of
 * `basisInto` away from the knots.
 */
import { describe, expect, it } from 'vitest';
import { basisInto, dersBasis } from './NurbsCore';

/** A seeded generator, so a failure reproduces. */
function generator(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
    };
}

/** A clamped knot vector of degree `d` on [0, 1], some inner knots repeated, and a span and parameter inside it. */
function sample(rnd: () => number) {
    const d = 1 + Math.floor(rnd() * 5);
    const count = d + 1 + Math.floor(rnd() * 6);
    const inner: number[] = [];
    for (let q = 0; q < count - d - 1; q++) inner.push(inner.length && rnd() < 0.2 ? inner[inner.length - 1] : 0.05 + 0.9 * rnd());
    inner.sort((a, b) => a - b);
    const k = [...Array<number>(d + 1).fill(0), ...inner, ...Array<number>(d + 1).fill(1)];
    const t = 0.02 + 0.96 * rnd();
    let i = d;
    while (i < count - 1 && t >= k[i + 1]) i++;
    return { k, d, i, t };
}

describe('dersBasis', () => {
    it('order 0 is the basis, and each order sums to zero', () => {
        const rnd = generator(2026);
        for (let trial = 0; trial < 500; trial++) {
            const { k, d, i, t } = sample(rnd);
            const ders = dersBasis(k, i, d, t, d + 1);
            const basis = basisInto(k, i, d, t, new Float64Array(d + 1));
            for (let r = 0; r <= d; r++) expect(ders[0][r]).toBeCloseTo(basis[r], 12);
            for (let m = 1; m <= d + 1; m++) {
                const sum = ders[m].reduce((a, b) => a + b, 0);
                const scale = Math.max(1, ...Array.from(ders[m], Math.abs));
                expect(Math.abs(sum) / scale).toBeLessThan(1e-10);
            }
            for (let r = 0; r <= d; r++) expect(ders[d + 1][r]).toBe(0);
        }
    });

    it('order 1 matches a central difference of the basis', () => {
        const rnd = generator(132);
        let checked = 0;
        for (let trial = 0; trial < 500; trial++) {
            const { k, d, i, t } = sample(rnd);
            const h = 1e-6;
            // Only where t ± h stays inside the span, so the same functions are nonzero.
            if (!(t - h > k[i] && t + h < k[i + 1])) continue;
            const ders = dersBasis(k, i, d, t, 1);
            const up = basisInto(k, i, d, t + h, new Float64Array(d + 1));
            const down = basisInto(k, i, d, t - h, new Float64Array(d + 1));
            for (let r = 0; r <= d; r++) {
                const fd = (up[r] - down[r]) / (2 * h);
                expect(Math.abs(ders[1][r] - fd)).toBeLessThan(1e-4 * Math.max(1, Math.abs(fd)));
            }
            checked++;
        }
        expect(checked).toBeGreaterThan(300);
    });
});
