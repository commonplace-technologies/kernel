import { afterEach, describe, expect, it } from 'vitest';
import type { Face } from './HalfEdgeMesh';
import { forgetRefusedPair, freeformPairsFirst, noteRefusedPair } from './ImprintPairOrder';

const face = (kind: string, id = kind): Face => ({ id, surface: { kind } }) as unknown as Face;

afterEach(forgetRefusedPair);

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
    it('puts the pair that refused the last try before them, whichever operand each face is in', () => {
        const facesA = [face('planar'), face('trimmed-patch')], facesB = [face('nurbs-surface'), face('ruled')];
        const near = [[0, 1], [0, 1]];
        const order = () => freeformPairsFirst(near, facesA, facesB, { pruned: 0 }).map(([k]) => k);
        expect(order()).toEqual([2, 0, 1, 3]);
        noteRefusedPair(facesB[1], facesA[1]);
        expect(order()).toEqual([3, 2, 0, 1]);
        forgetRefusedPair();
        expect(order()).toEqual([2, 0, 1, 3]);
    });
});
