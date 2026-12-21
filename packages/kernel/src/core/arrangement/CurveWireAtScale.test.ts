/**
 * A long connected wire of curves draws in time that grows with its length,
 * not its square: each draw adopts the plane into a fresh arrangement, so
 * every draw inserts the whole wire again. Two things made that cubic over
 * a drawing:
 * - a curved fragment was filed everywhere in the arrangement's grid, so
 *   each insertion's weld and crossing scans projected onto every curve;
 * - each insertion asked the curve-intersection solver again about every
 *   pair of neighbors the draws before had already solved.
 * (Found drawing IFC alignments: 600 connected cubics took about 4 minutes.)
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Arrangement2D } from './Arrangement2D';
import { ArrangementIndex } from './ArrangementIndex';
import { intersectGeoms, type Bezier2D } from './Curve2D';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

const N = 200;
const at = (i: number) => ({ x: 10 * i, y: 3 * Math.sin(0.3 * i) });
const piece = (i: number): Bezier2D => {
    const a = at(i), b = at(i + 1);
    return { kind: 'bezier', ctrl: [a, { x: a.x + 3, y: a.y + 1 }, { x: b.x - 3, y: b.y - 1 }, b] };
};

describe('a long wire of curves', () => {
    it('reads only the curved fragments near each insertion', () => {
        const near = vi.spyOn(ArrangementIndex.prototype, 'fragmentsNear');
        try {
            const arr = new Arrangement2D();
            for (let i = 0; i < N; i++) arr.insertCurve(piece(i));
            expect(arr.failure).toBeNull();
            // Each piece meets its two neighbors and nothing else.
            const late = near.mock.results.slice(-50).map((r) => (r.value as unknown[]).length);
            expect(Math.max(...late)).toBeLessThan(10); // every curve (about N) when filed everywhere
        } finally {
            near.mockRestore();
        }
    });

    it('keeps what the solver found for a pair of neighbors', () => {
        const p = piece(0), q = piece(1);
        const g = { a: p.ctrl[0], b: p.ctrl[3], curve: p };
        const h = { a: q.ctrl[0], b: q.ctrl[3], curve: q };
        const first = intersectGeoms(g, h, 1e-9);
        expect(first).not.toBeNull();
        // The same numbers in new objects (as the next draw's fresh arrangement gives them).
        const again = intersectGeoms(structuredClone(g), structuredClone(h), 1e-9);
        expect(again).toBe(first);
        // Any number changed is a new question.
        const moved = { ...h, b: { x: h.b.x, y: h.b.y + 1e-12 } };
        expect(intersectGeoms(g, moved, 1e-9)).not.toBe(first);
    });
});
