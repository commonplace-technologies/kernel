import { describe, expect, it } from 'vitest';
import type { Face } from './HalfEdgeMesh';
import { freeformPairsFirst } from './ImprintPairOrder';

const face = (kind: string): Face => ({ surface: { kind } }) as unknown as Face;

describe('freeformPairsFirst', () => {
    it('puts the pairs of two freeform faces first, each part in the all-pairs order, and counts the pruned pairs', () => {
        const facesA = [face('planar'), face('trimmed-patch'), face('nurbs-surface')];
        const facesB = [face('trimmed-patch'), face('ruled'), face('nurbs-surface-bicubic')];
        const stats = { pruned: 0 };
        const order = freeformPairsFirst([[0, 1, 2], [0, 1, 2], [2]], facesA, facesB, stats);
        expect(order).toEqual([
            [3, 1, 0], [5, 1, 2], [6, 2, 2],
            [0, 0, 0], [1, 0, 1], [2, 0, 2], [4, 1, 1],
        ]);
        expect(stats.pruned).toBe(2);
    });
});
