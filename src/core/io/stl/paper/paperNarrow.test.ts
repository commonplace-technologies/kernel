import { describe, expect, it } from 'vitest';
import { narrowerThan } from './paperNarrow';
import type { V2 } from './paperMesh';

const rect = (w: number, h: number): V2[] => [[0, 0], [w, 0], [w, h], [0, h]];
const ring = (r: number, n = 64): V2[] => Array.from({ length: n }, (_, i): V2 => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]);

describe('narrowerThan', () => {
    it('a strip narrower than the gap is', () => expect(narrowerThan([rect(40, 3)], 4)).toBe(true));
    it('a strip wider than the gap is not, however long', () => expect(narrowerThan([rect(400, 5)], 4)).toBe(false));
    it('a square larger than the gap is not', () => expect(narrowerThan([rect(10, 10)], 4)).toBe(false));
    it('a thin ring is, though its box is large', () => {
        expect(narrowerThan([ring(50), ring(47).reverse()], 4)).toBe(true);
        expect(narrowerThan([ring(50), ring(40).reverse()], 4)).toBe(false);
    });
    it('a sliver with fewer than three corners is', () => expect(narrowerThan([[[0, 0], [30, 0]]], 4)).toBe(true));
    it('no gap leaves nothing off', () => expect(narrowerThan([rect(1, 1)], 0)).toBe(false));
});
