/**
 * `flipSlivers`: an edge of a sliver inside its face flipped, so two
 * slivers of neighboring faces do not lie folded flat onto each other.
 */
import { describe, expect, it } from 'vitest';
import { flipSlivers } from './sliverFlips';

type V3 = [number, number, number];

function normal(tris: readonly number[], p: readonly number[], t: number): V3 {
    const P = (i: number): V3 => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
    const [a, b, c] = [P(tris[3 * t]), P(tris[3 * t + 1]), P(tris[3 * t + 2])];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

/** Pairs of triangles across an edge wound against each other, within a hair of one plane. */
function folds(tris: readonly number[], p: readonly number[]): number {
    const by = new Map<string, number>();
    for (let t = 0; t < tris.length / 3; t++) for (let k = 0; k < 3; k++) by.set(`${tris[3 * t + k]},${tris[3 * t + ((k + 1) % 3)]}`, t);
    let n = 0;
    for (const [e, t] of by) {
        const [a, b] = e.split(',');
        const u = by.get(`${b},${a}`);
        if (u === undefined || u < t) continue;
        const x = normal(tris, p, t), y = normal(tris, p, u);
        if ((x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / (Math.hypot(...x) * Math.hypot(...y)) < -0.99) n++;
    }
    return n;
}

describe('flipSlivers', () => {
    // Two faces meet along a run c0, c1, c2, c3 that is a hair out of line (c1 and c2 lifted by 1e-6).
    // Face 0 lies beyond the run toward +y, face 1 toward -y; each cuts a sliver across it, and the
    // two slivers, sharing c1–c2, face -y and +y: folded flat onto each other.
    const p = [0, 0, 0, 1, 0, 1e-6, 2, 0, 1e-6, 3, 0, 0, 1.5, 1, 0, 1.5, -1, 0];
    const [c0, c1, c2, c3, top, bottom] = [0, 1, 2, 3, 4, 5];
    const faceOf = [0, 0, 0, 1, 1, 1];
    const soup = [c0, c1, c2, c0, c2, top, c2, c3, top, c3, c2, c1, c3, c1, bottom, c1, c0, bottom];

    it('flips an edge inside a face where its sliver lies folded onto a neighbor\'s', () => {
        expect(folds(soup, p)).toBe(1);
        const tris = [...soup];
        expect(flipSlivers(tris, p, faceOf)).toBeGreaterThan(0);
        expect(folds(tris, p)).toBe(0);
        // Each face keeps its outline: the edges it shares with the other run the same way as before.
        const shared = (t: readonly number[]) => {
            const out = new Set<string>();
            for (let i = 0; i < t.length / 3; i++) for (let k = 0; k < 3; k++) out.add(`${faceOf[i]}:${t[3 * i + k]},${t[3 * i + ((k + 1) % 3)]}`);
            return [...out].filter((e) => { const [f, ab] = e.split(':'); const [a, b] = ab.split(','); return out.has(`${1 - Number(f)}:${b},${a}`); }).sort();
        };
        expect(shared(tris)).toEqual(shared(soup));
        // The face whose sliver was flipped faces the way it does, every triangle of it.
        const flipped = [0, 1, 2].every((t) => tris.slice(3 * t, 3 * t + 3).join() === soup.slice(3 * t, 3 * t + 3).join()) ? [3, 4, 5] : [0, 1, 2];
        for (const t of flipped) expect(normal(tris, p, t)[2]).toBeGreaterThan(0);
    });

    it('leaves a face with no sliver as it is, even where the other diagonal would be better', () => {
        // The triangle (p0, p1, p2) has an angle of about 11 degrees: narrow, but no sliver.
        const q = [0, 0, 0, 1, -0.2, 0, 2, 0, 0, 1, 1, 0];
        const tris = [0, 1, 2, 0, 2, 3];
        expect(flipSlivers(tris, q, [0, 0])).toBe(0);
        expect(tris).toEqual([0, 1, 2, 0, 2, 3]);
    });
});
