/**
 * ADR-118 build order, the imprint's speed — a loop piece read by
 * evaluation (`fn`) that is kept (`keepPieceTransitions`, every cached face
 * model's) answers a query it has answered before without evaluating, and
 * answers it exactly as a piece that is not kept does. Counted, not timed:
 * the gate is the number of evaluations, the ratio of repeated reads to the
 * first one.
 */
import { describe, expect, it } from 'vitest';
import {
    keepPieceTransitions, loopContains, pieceTransitions, regionContains,
    type Implicit2, type Loop2, type P2, type Piece2, type Region,
} from './FaceTrimRegion';

/** A unit circle about `c` as two `fn` halves, counting every evaluation. */
function countedCircle(c: P2): { pieces: Piece2[]; count: () => number } {
    let n = 0;
    const half = (from: number): Piece2 => {
        const at = (s: number): P2 => {
            n++;
            const th = Math.PI * (from + s);
            return [c[0] + Math.cos(th), c[1] + Math.sin(th)];
        };
        return { kind: 'fn', at, a: at(0), b: at(1) };
    };
    const pieces = [half(0), half(1)];
    n = 0;
    return { pieces, count: () => n };
}

const ROWS: readonly number[] = [-0.75, -0.3, 0, 0.2, 0.6, 0.95];

describe('a kept fn piece remembers its transitions by query', () => {
    it('answers as an unkept piece does, and a repeated query evaluates nothing', () => {
        const plain = countedCircle([0, 0]);
        const kept = countedCircle([0, 0]);
        for (const p of kept.pieces) keepPieceTransitions(p);
        for (const y of ROWS) {
            const q: Implicit2 = { kind: 'line', n: [0, 1], c: -y };
            for (let k = 0; k < 2; k++) {
                expect(kept.pieces.map((p) => pieceTransitions(p, q))).toEqual(plain.pieces.map((p) => pieceTransitions(p, q)));
            }
        }
        const circle: Implicit2 = { kind: 'circle', c: [0.5, 0], r: 0.75 };
        expect(kept.pieces.map((p) => pieceTransitions(p, circle))).toEqual(plain.pieces.map((p) => pieceTransitions(p, circle)));
        // The plain piece read every query twice; the kept one once.
        expect(plain.count()).toBeGreaterThan(0);
        const first = kept.count();
        for (const y of ROWS) for (const p of kept.pieces) pieceTransitions(p, { kind: 'line', n: [0, 1], c: -y });
        pieceTransitions(kept.pieces[0], circle);
        expect(kept.count()).toBe(first);
    });

    it('a caller changing what it was given does not change the next answer', () => {
        const kept = countedCircle([0, 0]);
        for (const p of kept.pieces) keepPieceTransitions(p);
        const q: Implicit2 = { kind: 'line', n: [0, 1], c: -0.4 };
        const a = pieceTransitions(kept.pieces[0], q);
        const before = a.map((t) => [...t]);
        a.length = 0;
        expect(pieceTransitions(kept.pieces[0], q).map((t) => [...t])).toEqual(before);
    });

    it('containment over a closed band reads each row once for its three period shifts', () => {
        // A circle of radius 1 about (3, 2) on a band of period 8: the point
        // and its copies one period either side are read on the same row.
        const plain = countedCircle([3, 2]);
        const kept = countedCircle([3, 2]);
        for (const p of kept.pieces) keepPieceTransitions(p);
        const region = (pieces: Piece2[]): Region => ({
            outer: { kind: 'path', pieces } as Loop2, holes: [], domain: { x0: 0, x1: 8, y0: 0, y1: 4 }, period: 8,
        });
        const rp = region(plain.pieces), rk = region(kept.pieces);
        const probes: P2[] = [[3, 2], [3.9, 2.1], [4.2, 2], [1, 2.5], [7.5, 1.5], [3, 2.99]];
        for (const [x, y] of probes) expect(regionContains(rk, x, y)).toBe(regionContains(rp, x, y));
        // The plain loop reads a row up to three times (x, x − period, x + period); the kept one once.
        const keptReads = kept.count(), plainReads = plain.count();
        expect(keptReads).toBeGreaterThan(0);
        expect(keptReads * 2).toBeLessThanOrEqual(plainReads);
        // And the same probes again read nothing new.
        for (const [x, y] of probes) regionContains(rk, x, y);
        expect(kept.count()).toBe(keptReads);
        expect(loopContains(rk.outer!, 3, 2.3)).toBe(true);
    });
});

describe('a loop of many kept fn pieces, indexed by the rows they sample', () => {
    it('answers every point as the plain even-odd reading does', () => {
        // A wavy ring of 96 fn pieces (ABC 00069438's host face: hundreds of
        // `patch-intersection` rims, each read by evaluation).
        const N = 96;
        const r = (th: number) => 1 + 0.15 * Math.sin(7 * th);
        const piece = (k: number): Piece2 => {
            const at = (s: number): P2 => {
                const th = (2 * Math.PI * (k + s)) / N;
                return [r(th) * Math.cos(th), r(th) * Math.sin(th)];
            };
            return { kind: 'fn', at, a: at(0), b: at(1) };
        };
        const pieces = Array.from({ length: N }, (_, k) => piece(k));
        for (const p of pieces) keepPieceTransitions(p);
        const loop = { kind: 'path', pieces } as Loop2;
        const region: Region = { outer: loop, holes: [], domain: null, period: null };
        for (let i = 0; i <= 24; i++) {
            for (let j = 0; j <= 24; j++) {
                const x = -1.3 + (2.6 * i) / 24 + 1e-3, y = -1.3 + (2.6 * j) / 24 + 2e-3;
                expect(regionContains(region, x, y)).toBe(loopContains(loop, x, y));
            }
        }
    });
});
