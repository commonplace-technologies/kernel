/**
 * Prepared containment boxes an arc piece by the arc, not its whole
 * circle (ABC 00066881: a face of 2,220 loop pieces root-solved some
 * twenty arcs per query). The box only decides which pieces are read; the
 * answer must be the unprepared `loopContains`, for every sweep, for
 * vertices that stand off the circle, and for points beside an arc's
 * extremes.
 */
import { describe, expect, it } from 'vitest';
import { loopContains, preparedRegionContains, type Loop2, type P2, type Piece2, type Region } from './FaceTrimRegion';

let seed = 11;
const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + ((b - a) * seed) / 2147483647; };

/** A loop of `n` arcs round the origin, each bulging out, vertices nudged off the circles by `off`. */
function arcLoop(n: number, off: number): Loop2 {
    const pieces: Piece2[] = [];
    const ang = Array.from({ length: n }, (_, i) => (2 * Math.PI * i) / n + rnd(-0.2, 0.2) / n);
    const pt = (th: number): P2 => [3 * Math.cos(th) + rnd(-off, off), 3 * Math.sin(th) + rnd(-off, off)];
    const verts = ang.map(pt);
    for (let i = 0; i < n; i++) {
        const a = verts[i], b = verts[(i + 1) % n];
        const t0 = ang[i], t1 = i + 1 < n ? ang[i + 1] : ang[0] + 2 * Math.PI;
        // A circle through near the two ends, centered inside: radius from the chord, a bulge.
        const r = rnd(1.6, 4), mid = (t0 + t1) / 2, h = 3 * Math.cos((t1 - t0) / 2);
        const c: P2 = [(h - Math.sqrt(Math.max(0, r * r - (3 * Math.sin((t1 - t0) / 2)) ** 2))) * Math.cos(mid), (h - Math.sqrt(Math.max(0, r * r - (3 * Math.sin((t1 - t0) / 2)) ** 2))) * Math.sin(mid)];
        const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
        let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - a0;
        while (sweep <= 0) sweep += 2 * Math.PI;
        pieces.push({ kind: 'arc', c, r, a0, sweep, a, b });
    }
    return { kind: 'path', pieces };
}

describe('prepared containment with arc-tight boxes', () => {
    for (const [n, off] of [[3, 0], [4, 1e-7], [7, 1e-4], [40, 0], [90, 1e-6]] as const) {
        it(`${n} arcs, vertices ${off} off their circles: same answers as loopContains`, () => {
            for (let trial = 0; trial < 20; trial++) {
                const loop = arcLoop(n, off);
                const r: Region = { outer: loop, holes: [], domain: null, period: null };
                const contains = preparedRegionContains(r);
                const pieces = (loop as Extract<Loop2, { kind: 'path' }>).pieces;
                for (let k = 0; k < 400; k++) {
                    // Half the queries at an arc's end or extreme rows/columns.
                    let x = rnd(-5, 5), y = rnd(-5, 5);
                    const p = pieces[k % pieces.length] as Extract<Piece2, { kind: 'arc' }>;
                    if (k % 4 === 1) y = p.c[1] + p.r;
                    if (k % 4 === 2) x = p.c[0] - p.r + rnd(-1e-9, 1e-9);
                    if (k % 4 === 3) y = p.a[1];
                    expect(contains(x, y)).toBe(loopContains(loop, x, y));
                }
            }
        });
    }
});
