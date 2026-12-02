/**
 * A Bézier trim piece that runs along the containment ray's row (every
 * control on the row: its polynomial against the row is identically zero)
 * changes side nowhere. The root search would subdivide the whole piece
 * to its interval budget to learn that; on the NIST FTC 10 imprint such
 * rows (a trim along a domain edge, `v` constant) cost tens of seconds a
 * face pair. The piece is passed over, and containment on and off the row
 * reads as before.
 */
import { describe, expect, it } from 'vitest';
import { loopContains, pieceTransitions, regionContains, type Piece2, type Region } from './FaceTrimRegion';

/** A cubic along `y = 1` from `x = 4` back to `x = 0`, weights not all one. */
const along: Piece2 = {
    kind: 'bez',
    h: [[4, 1, 1], [3 * 0.8, 0.8, 0.8], [1 * 1.2, 1.2, 1.2], [0, 1, 1]],
    a: [4, 1], b: [0, 1],
};

const region: Region = {
    outer: { kind: 'path', pieces: [
        { kind: 'seg', a: [0, 0], b: [4, 0] },
        { kind: 'seg', a: [4, 0], b: [4, 1] },
        along,
        { kind: 'seg', a: [0, 1], b: [0, 0] },
    ] },
    holes: [],
    domain: null,
    period: null,
};

describe('a Bézier piece along the row', () => {
    it('has no transitions on its own row', () => {
        expect(pieceTransitions(along, { kind: 'line', n: [0, 1], c: -1 })).toEqual([]);
    });

    it('containment off the row reads inside and outside as the loop does', () => {
        for (const [x, y] of [[2, 0.5], [0.5, 0.25], [3.9, 0.9], [2, 1.5], [5, 0.5], [-1, 0.5]] as const) {
            const loop = region.outer!;
            expect(regionContains(region, x, y)).toBe(loopContains(loop, x, y));
        }
        expect(regionContains(region, 2, 0.5)).toBe(true);
        expect(regionContains(region, 2, 1.5)).toBe(false);
    });

    it('many queries on the row finish quickly', () => {
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) loopContains(region.outer!, (4 * i) / 2000, 1);
        expect(performance.now() - t0).toBeLessThan(2000);
    });
});
