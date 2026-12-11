/**
 * The render cells of a small piece of a large grid surface are counted
 * over the piece (`GridLinesWithin.ts`): the guard
 * `hunt-d51db0e2ea-3` is the sliver this was found on.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { gridCellCounts, type GridSurfaceValue } from '../math/GridSurface';
import { evenGrid } from '../math/GridRegionTrim';
import { evenGridWithin, gridCountsWithin, uvBoxOf } from './GridLinesWithin';

/** One bicubic Bézier patch, a dome over the unit square. */
function dome(): GridSurfaceValue {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i / 3, j / 3, (i === 1 || i === 2) && (j === 1 || j === 2) ? 1 : 0));
    const knots = [0, 0, 0, 0, 1, 1, 1, 1];
    return { kind: 'nurbs-surface-bicubic', surface: { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: controls.map(() => 1), knotsU: knots, knotsV: knots } };
}

const SHAPE = { cells: true };

describe('GridLinesWithin', () => {
    it('makes the even lines of the whole domain when given no span', () => {
        for (const n of [1, 2, 7, 128]) expect(evenGridWithin(n)).toEqual(evenGrid(n));
    });

    it('makes the lines that meet a span, one either side of it, and the domain ends', () => {
        expect(evenGridWithin(100, [0.255, 0.275])).toEqual([0, 0.25, 0.26, 0.27, 0.28, 1]);
        expect(evenGridWithin(4, [0, 1])).toEqual(evenGrid(4));
    });

    it('reads the box of the rings', () => {
        expect(uvBoxOf([[[0.2, 0.5], [0.3, 0.4], [0.25, 0.45]]])).toEqual({ u: [0.2, 0.3], v: [0.4, 0.5] });
        expect(uvBoxOf(null)).toBeNull();
    });

    it('counts as before for no box, a box of the whole domain, or no cell cap', () => {
        const g = dome();
        const whole = gridCellCounts(g, 1e-9, 4, 128, SHAPE);
        expect(gridCountsWithin(g, 1e-9, 4, 128, SHAPE, null)).toEqual(whole);
        expect(gridCountsWithin(g, 1e-9, 4, 128, SHAPE, { u: [0, 1], v: [0, 1] })).toEqual(whole);
        expect(gridCountsWithin(g, 1e-9, 4, 128, {}, { u: [0.4, 0.45], v: [0.4, 0.45] })).toEqual(gridCellCounts(g, 1e-9, 4, 128, {}));
    });

    it('puts the capped cells inside a small box', () => {
        const g = dome();
        const [wu, wv] = gridCellCounts(g, 1e-9, 4, 128, SHAPE);
        const box = { u: [0.4, 0.45], v: [0.4, 0.45] } as const;
        const [nu, nv] = gridCountsWithin(g, 1e-9, 4, 128, SHAPE, box);
        const inside = (n: number, span: readonly [number, number]) => evenGridWithin(n, span).length - 3;
        // The whole domain's cap leaves the box a handful of cells each way.
        expect(inside(wu, box.u) * inside(wv, box.v)).toBeLessThan(64);
        // Counted over the box, it has about the cap's cells, and no more.
        const cells = inside(nu, box.u) * inside(nv, box.v);
        expect(cells).toBeGreaterThan(0.5 * 128 * 128);
        expect(cells).toBeLessThanOrEqual(128 * 128 * 1.1);
    });

    it('reads a box no narrower than a sixty-fourth each way', () => {
        const g = dome();
        expect(gridCountsWithin(g, 1e-12, 4, 128, SHAPE, { u: [0.5, 0.5], v: [0.5, 0.5] }))
            .toEqual(gridCountsWithin(g, 1e-12, 4, 128, SHAPE, { u: [0.5, 0.5 + 1 / 64], v: [0.5, 0.5 + 1 / 64] }));
    });
});
