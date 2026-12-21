/**
 * The grid locator answers as the scan over every piece: the first piece
 * whose closed range holds the point, else the nearest. Pieces in a
 * shuffled order, points inside, on breaks and corners, and outside.
 */
import { describe, expect, it } from 'vitest';
import { patchLocator } from './PatchLocate';

let seed = 3;
const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + ((b - a) * seed) / 2147483647; };

function scan(pieces: ReadonlyArray<{ u0: number; u1: number; v0: number; v1: number }>, u: number, v: number): number {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        const d = Math.max(p.u0 - u, 0, u - p.u1) + Math.max(p.v0 - v, 0, v - p.v1);
        if (d < bestD) { bestD = d; best = i; }
        if (d === 0) break;
    }
    return best;
}

describe('patchLocator', () => {
    it("a shuffled knot grid of 12 × 9 pieces, points inside and outside: same piece as the scan", () => {
        const us = [0, 0.05, 0.1, 0.3, 0.31, 0.5, 0.55, 0.6, 0.7, 0.8, 0.9, 0.95, 1];
        const vs = [-2, -1, -0.5, 0, 0.25, 1, 1.5, 2, 2.5, 3];
        const pieces = [];
        for (let i = 0; i + 1 < us.length; i++) for (let j = 0; j + 1 < vs.length; j++) pieces.push({ u0: us[i], u1: us[i + 1], v0: vs[j], v1: vs[j + 1] });
        for (let i = pieces.length - 1; i > 0; i--) { const k = Math.floor(rnd(0, i + 1)); [pieces[i], pieces[k]] = [pieces[k], pieces[i]]; }
        const locate = patchLocator(pieces);
        for (let n = 0; n < 5000; n++) {
            let u = rnd(-0.2, 1.2), v = rnd(-2.5, 3.5);
            if (n % 3 === 1) u = us[n % us.length];
            if (n % 4 === 2) v = vs[n % vs.length];
            expect(locate(u, v)).toBe(scan(pieces, u, v));
        }
    });
});
