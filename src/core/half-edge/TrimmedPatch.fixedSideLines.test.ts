/**
 * A fixed neighbor's samples along a domain
 * side of a NURBS face are its cell lines there, and the face's own even
 * lines must not cut that side between them. Only the rational patch
 * dropped its even lines; a NURBS face kept them, and the region trace
 * had to split its rings at the crossings and retry. `gridLinesFor` now
 * draws no even line strictly inside a fixed run's span, on every grid
 * kind, and keeps them outside it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { gridLinesFor } from './TrimmedPatch';
import type { GridSurfaceValue } from '../math/GridSurface';

/** A doubly curved 4 × 4 NURBS sheet over [0, 3]², a bump in the middle. */
function dome(): GridSurfaceValue {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, (i === 1 || i === 2) && (j === 1 || j === 2) ? 1 : 0));
            weights.push(1);
        }
    }
    return {
        kind: 'nurbs-surface-bicubic',
        surface: { degreeU: 3, degreeV: 3, controls, weights, countU: 4, countV: 4, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] },
    };
}

const sevenths = Array.from({ length: 8 }, (_, i) => i / 7);
const between = (lines: readonly number[], lo: number, hi: number) => lines.filter((x) => x > lo + 1e-9 && x < hi - 1e-9);

describe('even cell lines on a NURBS face keep off a fixed side', () => {
    const g = dome();
    const deviation = 1e-3;

    it('control: with no fixed side the face is cut on even lines', () => {
        const { uGrid } = gridLinesFor(g, deviation, 4, 64);
        expect(uGrid.length).toBeGreaterThan(8);
    });

    it('a fixed run along the whole of v = 0 makes the u lines its samples alone', () => {
        const { uGrid, vGrid } = gridLinesFor(g, deviation, 4, 64, { u: sevenths, v: [], uFixed: [[0, 1]], vFixed: [] });
        expect(uGrid).toEqual(sevenths.map((x) => (x === 0 || x === 1 ? x : expect.closeTo(x, 12))));
        // `v` is not fixed: still cut for the chord.
        expect(vGrid.length).toBeGreaterThan(8);
    });

    it('a fixed run over part of a side keeps the even lines beyond it', () => {
        const run = [0, 0.1, 0.2, 0.3, 0.4];
        const free = gridLinesFor(g, deviation, 4, 64).uGrid;
        const { uGrid } = gridLinesFor(g, deviation, 4, 64, { u: run, v: [], uFixed: [[0, 0.4]], vFixed: [] });
        expect(between(uGrid, 0, 0.4)).toEqual([0.1, 0.2, 0.3].map((x) => expect.closeTo(x, 12)));
        expect(between(uGrid, 0.4, 1)).toEqual(between(free, 0.4, 1));
    });

    it('extra lines with no span (a domain\'s pieces) keep every even line', () => {
        const free = gridLinesFor(g, deviation, 4, 64).uGrid;
        const { uGrid } = gridLinesFor(g, deviation, 4, 64, { u: [0.5], v: [] });
        for (const x of free) expect(uGrid).toContain(x);
    });
});
