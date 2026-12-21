/**
 * `cancelFins` keys every triangle by a number, also past 2^17 vertices,
 * where `V³` is not exact and it used to key by a string: that was its
 * largest cost on a print export (0.68 s of 2.85 s, 2026-10-24 exporter
 * bench). Both paths must remove the same triangles.
 */
import { describe, it, expect } from 'vitest';
import { cancelFins } from './MeshGLConverter';

/** The triangles the string-keyed pairing removed, for comparison. */
function referenceDead(tris: readonly number[]): Set<number> {
    const open = new Map<string, number>();
    const dead = new Set<number>();
    for (let t = 0; t < tris.length / 3; t++) {
        const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
        const lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi;
        const parity = +((a === lo && b === mid) || (b === lo && c === mid) || (c === lo && a === mid));
        const key = `${lo}|${mid}|${hi}`;
        const other = open.get(key);
        if (other === undefined) open.set(key, 2 * t + parity);
        else if ((other & 1) !== parity) { dead.add(other >> 1).add(t); open.delete(key); }
    }
    return dead;
}

/** Triangles on `numVerts` vertices, with fins, and repeats of the same winding. */
function soup(numVerts: number): number[] {
    const tris: number[] = [];
    let seed = 7;
    const next = (): number => (seed = (seed * 48271) % 2147483647) % numVerts;
    for (let k = 0; k < 4000; k++) {
        const a = next(), b = next(), c = next();
        if (a === b || b === c || a === c) continue;
        tris.push(a, b, c);
        if (k % 3 === 0) tris.push(b, a, c); // a fin
        if (k % 5 === 0) tris.push(c, a, b); // the same winding: kept
    }
    return tris;
}

describe('cancelFins', () => {
    for (const numVerts of [1000, 2 ** 17 + 5, 3_000_000]) {
        it(`removes exactly the fins on ${numVerts} vertices`, () => {
            const tris = soup(numVerts);
            const dead = referenceDead(tris);
            const n = tris.length / 3;
            const keep = (_: number, t: number): boolean => !dead.has(t);
            const want = Array.from({ length: n }, (_, t) => t).filter(keep);
            const ids = Array.from({ length: n }, (_, t) => t);
            expect(dead.size).toBeGreaterThan(0);

            cancelFins(tris, ids, numVerts);
            expect(ids).toEqual(want);
            const original = soup(numVerts);
            expect(tris).toEqual(want.flatMap((t) => original.slice(3 * t, 3 * t + 3)));
        });
    }
});
