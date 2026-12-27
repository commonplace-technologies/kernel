/**
 * Prepared containment indexes a region's holes by strip once it has many,
 * and an outline of thousands of short pieces by finer strips (ABC
 * 00060833: a plate's outline of 2,916 pieces read ~200 per query). The
 * indexes only decide which holes and pieces are read; the answer must be
 * the unprepared one: inside the outer loop and in no hole, for points
 * inside holes, on hole edges and rows, in a disc hole, and with a period.
 */
import { describe, expect, it } from 'vitest';
import { loopContains, preparedRegionContains, type Loop2, type P2, type Region } from './FaceTrimRegion';

let seed = 7;
const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + ((b - a) * seed) / 2147483647; };

const square = (x0: number, y0: number, x1: number, y1: number): Loop2 => {
    const p: P2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    return { kind: 'path', pieces: p.map((a, i) => ({ kind: 'seg' as const, a, b: p[(i + 1) % 4] })) };
};

function naive(r: Region, x: number, y: number): boolean {
    const shifts = r.period === null ? [0] : [0, -r.period, r.period];
    const inLoop = (l: Loop2) => shifts.some((s) => loopContains(l, x + s, y));
    if (r.outer && !inLoop(r.outer)) return false;
    return !r.holes.some(inLoop);
}

describe('prepared containment with holes indexed by strip', () => {
    for (const period of [null, 10] as const) {
        it(`hundreds of holes${period ? ', with a period' : ''}: same answers as reading every hole`, () => {
            const holes: Loop2[] = [];
            for (let i = 0; i < 300; i++) {
                const x = rnd(0.5, 9), y = rnd(0.5, 9), w = rnd(0.01, 0.4), h = rnd(0.01, 0.4);
                holes.push(square(x, y, x + w, y + h));
            }
            holes.push({ kind: 'disc', inside: (x, y) => (x - 5) ** 2 + (y - 5) ** 2 < 0.04 });
            const r: Region = { outer: square(0, 0, 10, 10), holes, domain: null, period };
            const contains = preparedRegionContains(r);
            for (let k = 0; k < 4000; k++) {
                let x = rnd(-1, 11), y = rnd(-1, 11);
                const hole = holes[k % 300] as Extract<Loop2, { kind: 'path' }>;
                const [a, b] = [hole.pieces[0].a, hole.pieces[2].a];
                if (k % 4 === 1) { x = (a[0] + b[0]) / 2; y = (a[1] + b[1]) / 2; }
                if (k % 4 === 2) y = a[1];
                if (k % 4 === 3) y = b[1];
                expect(contains(x, y)).toBe(naive(r, x, y));
            }
        });
    }

    it('a closed band whose outline was walked the other way round, asked past its seam', () => {
        // A piece of a round wall: its outline runs over [-1, 0], a foot found past the seam reads 1.03.
        const r: Region = { outer: square(-1, 0.7, 0, 1), holes: [], domain: { x0: 0, x1: 1, y0: 0, y1: 1 }, period: 1 };
        const contains = preparedRegionContains(r);
        for (const x of [-0.97, 0.03, 1.03, 2.03]) {
            expect(contains(x, 0.85)).toBe(true);
            expect(contains(x, 0.5)).toBe(false);
        }
    });

    it('an outline of thousands of short pieces (a comb): same answers as loopContains', () => {
        // Teeth along the bottom and top: many short pieces on a few rows.
        const pts: P2[] = [];
        const teeth = 700;
        for (let i = 0; i < teeth; i++) pts.push([i / 70, 0], [i / 70, 0.3], [(i + 0.5) / 70, 0.3], [(i + 0.5) / 70, 0]);
        pts.push([10, 0], [10, 10]);
        for (let i = teeth - 1; i >= 0; i--) pts.push([(i + 0.5) / 70, 10], [(i + 0.5) / 70, 9.6], [i / 70, 9.6], [i / 70, 10]);
        const outer: Loop2 = { kind: 'path', pieces: pts.map((a, i) => ({ kind: 'seg' as const, a, b: pts[(i + 1) % pts.length] })) };
        const r: Region = { outer, holes: [], domain: null, period: null };
        const contains = preparedRegionContains(r);
        // The reference reads all ~5,600 pieces per query (~0.4 ms each),
        // so the query count is what this case costs: 1,500 keeps 500 per
        // kind (bottom rows, top rows, exact tooth rows) at under 1 s.
        for (let k = 0; k < 1500; k++) {
            const x = rnd(-0.5, 10.5);
            const y = k % 3 === 0 ? rnd(-0.5, 0.5) : k % 3 === 1 ? rnd(9.5, 10.5) : [0, 0.3, 9.6, 10][k % 4];
            expect(contains(x, y)).toBe(loopContains(outer, x, y));
        }
    });
});
