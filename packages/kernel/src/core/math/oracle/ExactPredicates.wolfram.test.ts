/**
 * The exact predicates the BSP and classify-and-select Booleans stand on
 * (ADR-036, ADR-118) against signs Wolfram Language computed in rational
 * arithmetic (`scripts/wolfram-oracle/predicates.wl`). Each grid moves one
 * point by whole ulps (`u = 2^-53`) about a spot where the predicate's
 * zero runs through the grid, so half the cells are within a few ulps of
 * degenerate. `predicates.wolfram.json` holds each grid's signs, row by
 * row, run-length encoded.
 *
 * Every point is built here exactly as Wolfram read it: decimal constants
 * are the doubles JavaScript parses them to, and the moves are exact.
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../linear';
import { orient2d, orient3d } from '../ExactPredicates';
import { orient2d as arrangementOrient2d } from '../../arrangement/predicates';
import fixture from './predicates.wolfram.json';

const u = 2 ** -53;
const n = fixture.n;

/** The grid's signs, `n × n`, `[i][j]`. */
function decode(rle: string): number[][] {
    const flat = rle.split(',').flatMap((run) => Array<number>(Number(run.slice(0, -1))).fill(run.endsWith('+') ? 1 : run.endsWith('-') ? -1 : 0));
    expect(flat).toHaveLength(n * n);
    return Array.from({ length: n }, (_, i) => flat.slice(i * n, (i + 1) * n));
}

/** Every cell of a grid whose sign `f(i, j)` is not the reference; and how often `naive` disagrees too. */
function sweep(name: keyof typeof fixture.grids, f: (i: number, j: number) => number, naive: (i: number, j: number) => number) {
    const g = fixture.grids[name];
    const want = decode(g.signs);
    const wrong: string[] = [];
    let naiveWrong = 0;
    for (let a = 0; a < n; a++) {
        for (let b = 0; b < n; b++) {
            const i = g.lo + a, j = g.lo + b;
            if (Math.sign(f(i, j)) !== want[a][b]) wrong.push(`(${i}, ${j})`);
            if (Math.sign(naive(i, j)) !== want[a][b]) naiveWrong++;
        }
    }
    return { wrong, naiveWrong };
}

describe('exact predicates against Wolfram', () => {
    it('the decimal constants are the doubles Wolfram read', () => {
        expect(17.3 * 2 ** 48).toBe(fixture.check['17.3 * 2^48']);
        expect(24.1 * 2 ** 47).toBe(fixture.check['24.1 * 2^47']);
    });

    const q = new Vector2(17.3, 17.3), r = new Vector2(24.1, 24.1 - 3 * 2 ** -48);
    const p2 = (i: number, j: number) => new Vector2(0.5 + i * u, 0.5 + (j + 237) * u);
    const naive2 = (a: Vector2, b: Vector2, c: Vector2) => (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x);

    it('orient2d: every sign of the grid about the line q r', () => {
        const { wrong, naiveWrong } = sweep('orient2d', (i, j) => orient2d(p2(i, j), q, r), (i, j) => naive2(p2(i, j), q, r));
        expect(wrong).toEqual([]);
        // The grid is hard: plain doubles get some of it wrong.
        expect(naiveWrong).toBeGreaterThan(0);
    });

    it('the arrangement\'s orient2d is this one (one implementation)', () => {
        expect(arrangementOrient2d).toBe(orient2d);
    });

    const b3 = new Vector3(17.3, 17.3, 17.3);
    const c3 = new Vector3(24.1, 24.1 - 3 * 2 ** -48, 24.1 + 5 * 2 ** -48);
    const d3 = new Vector3(-3.7, 9.1, 2.7);
    const a3 = (i: number, j: number) => new Vector3(0.5 + i * u, 0.5 + j * u, 0.5 - 482 * u);
    const naive3 = (a: Vector3, b: Vector3, c: Vector3, d: Vector3) =>
        d.clone().sub(a).dot(b.clone().sub(a).cross(c.clone().sub(a)));

    it('orient3d: every sign of the grid about the plane b c d', () => {
        const { wrong, naiveWrong } = sweep('orient3d', (i, j) => orient3d(a3(i, j), b3, c3, d3), (i, j) => naive3(a3(i, j), b3, c3, d3));
        expect(wrong).toEqual([]);
        expect(naiveWrong).toBeGreaterThan(0);
    });
});
