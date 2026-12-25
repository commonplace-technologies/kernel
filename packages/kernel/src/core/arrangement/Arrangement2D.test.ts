/**
 * Arrangement2D — direct unit tests (ADR-080 Phase 0 spike).
 *
 * Faces are DERIVED 2-cells: these tests pin the structural behaviors the
 * detectFace event cascade has historically needed per-bug guards for —
 * crossings, chords, erase-heal round trips, slits, holes, T-junctions,
 * collinear overlaps, and near-degenerate slivers.
 */
import { describe, it, expect } from 'vitest';
import { Arrangement2D, cellContains, interiorPoint, type Cell } from './Arrangement2D';
import { orient2d, signedAreaSign, type Pt } from './predicates';

const P = (x: number, y: number) => ({ x, y });

function areas(arr: Arrangement2D): number[] {
    return arr
        .cells()
        .map((c) => c.area)
        .sort((a, b) => a - b);
}

describe('predicates', () => {
    it('orient2d returns exact signs on trivially separated points', () => {
        expect(orient2d(P(0, 0), P(1, 0), P(0, 1))).toBeGreaterThan(0);
        expect(orient2d(P(0, 0), P(1, 0), P(0, -1))).toBeLessThan(0);
        expect(orient2d(P(0, 0), P(1, 0), P(2, 0))).toBe(0);
    });

    it('orient2d resolves signs the float path cannot (adaptive fallback)', () => {
        // The classic near-collinear torture: c on the line through a-b up
        // to double rounding. Naive float cross products misclassify some
        // of these; the adaptive predicate must give the exact sign.
        const a = P(0.1, 0.1);
        const b = P(0.1 + 8 * Number.EPSILON, 0.1 + 8 * Number.EPSILON);
        // Exactly collinear with the direction (1,1) from a:
        const cOn = P(0.1 + 4 * Number.EPSILON, 0.1 + 4 * Number.EPSILON);
        expect(orient2d(a, b, cOn)).toBe(0);
        // One ulp off the line:
        const cOff = P(0.1 + 4 * Number.EPSILON, 0.1 + 5 * Number.EPSILON);
        const s = orient2d(a, b, cOff);
        expect(s).not.toBe(0);
    });

    it('signedAreaSign classifies CCW / CW / degenerate out-and-back cycles', () => {
        expect(signedAreaSign([P(0, 0), P(1, 0), P(0, 1)])).toBe(1);
        expect(signedAreaSign([P(0, 0), P(0, 1), P(1, 0)])).toBe(-1);
        // A slit traversal (out and back) has exactly zero area.
        expect(signedAreaSign([P(0, 0), P(1, 0), P(2, 0), P(1, 0)])).toBe(0);
    });
});

describe('Arrangement2D — cells derived from the segment set', () => {
    it('two crossing segments produce 4 sub-fragments, a shared vertex, and no bounded cell', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(2, 2));
        arr.insertSegment(P(0, 2), P(2, 0));
        expect(arr.fragmentCount).toBe(4);
        expect(arr.vertexCount).toBe(5); // 4 endpoints + welded crossing at (1,1)
        expect(arr.cells()).toHaveLength(0);
    });

    it('a closed triangle is one bounded cell with the right area', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(4, 0), P(0, 3));
        arr.insertSegment(P(0, 3), P(0, 0));
        const cells = arr.cells();
        expect(cells).toHaveLength(1);
        expect(cells[0].area).toBeCloseTo(6, 9);
        expect(cells[0].holes).toHaveLength(0);
    });

    it('a chord across a rectangle yields two cells; erasing it heals back to one (order-invariant set semantics)', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(4, 0), P(4, 2));
        arr.insertSegment(P(4, 2), P(0, 2));
        arr.insertSegment(P(0, 2), P(0, 0));
        expect(arr.cells()).toHaveLength(1);
        const before = arr.cells();

        const chord = arr.insertSegment(P(2, 0), P(2, 2));
        expect(areas(arr)).toEqual([4, 4]);

        const diff = Arrangement2D.cellDiff(before, arr.cells());
        expect(diff.killed.length + diff.survived.filter((s) => s.changed).length).toBeGreaterThan(0);

        arr.removeSegment(chord);
        const healed = arr.cells();
        expect(healed).toHaveLength(1);
        expect(healed[0].area).toBeCloseTo(8, 9);
    });

    it('a dangling slit inside a cell leaves exactly one cell (and the slit does not change its area)', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(4, 0), P(4, 4));
        arr.insertSegment(P(4, 4), P(0, 4));
        arr.insertSegment(P(0, 4), P(0, 0));
        // Slit attached to the boundary, poking inward:
        arr.insertSegment(P(2, 0), P(2, 2));
        const cells = arr.cells();
        expect(cells).toHaveLength(1);
        expect(cells[0].area).toBeCloseTo(16, 9);

        // Fully interior floating slit — a zero-area hole contour:
        arr.insertSegment(P(1, 3), P(3, 3));
        const cells2 = arr.cells();
        expect(cells2).toHaveLength(1);
        expect(cells2[0].area).toBeCloseTo(16, 9);
    });

    it('square-in-square: outer cell gains a hole, inner square is its own cell', () => {
        const arr = new Arrangement2D();
        for (const [a, b] of [
            [P(0, 0), P(6, 0)],
            [P(6, 0), P(6, 6)],
            [P(6, 6), P(0, 6)],
            [P(0, 6), P(0, 0)],
            [P(2, 2), P(4, 2)],
            [P(4, 2), P(4, 4)],
            [P(4, 4), P(2, 4)],
            [P(2, 4), P(2, 2)],
        ]) {
            arr.insertSegment(a, b);
        }
        const cells = arr.cells().sort((c, d) => c.area - d.area);
        expect(cells).toHaveLength(2);
        expect(cells[0].area).toBeCloseTo(4, 9); // inner square
        expect(cells[0].holes).toHaveLength(0);
        expect(cells[1].area).toBeCloseTo(32, 9); // 36 − 4
        expect(cells[1].holes).toHaveLength(1);
    });

    it('T-junction: a segment ending on another segment interior splits it', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(2, 0), P(2, 3)); // endpoint lands mid-segment
        expect(arr.fragmentCount).toBe(3);
        expect(arr.vertexCount).toBe(4);
        expect(arr.cells()).toHaveLength(0);
    });

    it('T-junctions close faces regardless of which segment came first', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(0, 2), P(4, 2));
        arr.insertSegment(P(0, 0), P(0, 2));
        arr.insertSegment(P(4, 0), P(4, 2));
        // Rectangle authored rails-first, posts-second — endpoints are all
        // exact endpoint welds. Now add a mid-post via two T-junctions:
        arr.insertSegment(P(2, 0), P(2, 2));
        expect(areas(arr)).toEqual([4, 4]);
    });

    it('collinear overlap welds into shared fragments instead of duplicating', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(2, 0), P(6, 0)); // overlaps [2,4]
        // Fragments: [0,2], [2,4] (shared), [4,6]
        expect(arr.fragmentCount).toBe(3);
        expect(arr.vertexCount).toBe(4);

        // Redraw exactly over an existing edge: nothing duplicates.
        arr.insertSegment(P(0, 0), P(4, 0));
        expect(arr.fragmentCount).toBe(3);
        expect(arr.vertexCount).toBe(4);
    });

    it('erasing one collinear-overlap stroke takes the shared edge with it', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        const s2 = arr.insertSegment(P(2, 0), P(6, 0));
        arr.removeSegment(s2);
        // The shared span [2,4] dies with s2 — an edge is one entity.
        expect(arr.fragmentCount).toBe(1);
        const arr2 = new Arrangement2D();
        const s1 = arr2.insertSegment(P(0, 0), P(4, 0));
        arr2.insertSegment(P(2, 0), P(6, 0));
        arr2.removeSegment(s1);
        expect(arr2.fragmentCount).toBe(1); // only [4,6] survives
    });

    it('near-degenerate sliver cells still extract with exact topology', () => {
        const arr = new Arrangement2D();
        const eps = 1e-7; // far above weld tol (1e-9 × diag ≈ 1e-8) — a real sliver
        arr.insertSegment(P(0, 0), P(10, 0));
        arr.insertSegment(P(10, 0), P(10, eps));
        arr.insertSegment(P(10, eps), P(0, 0));
        const cells = arr.cells();
        expect(cells).toHaveLength(1);
        expect(cells[0].area).toBeCloseTo((10 * eps) / 2, 12);
    });

    it('welds crossings within the scale-relative tolerance to one vertex', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(2, 2));
        arr.insertSegment(P(0, 2), P(2, 0)); // crossing at (1,1)
        // A third segment through (almost) the same crossing point:
        const diag = Math.hypot(2, 2);
        const nudge = 0.1 * 1e-9 * diag; // inside weld tolerance
        arr.insertSegment(P(1 + nudge, 0), P(1 + nudge, 2));
        // All three lines share ONE welded crossing vertex: 3 segments split
        // into 6 fragments around it + 6 outer endpoints + 1 center.
        expect(arr.vertexCount).toBe(7);
        expect(arr.fragmentCount).toBe(6);
    });

    it('order-invariance: shuffled insertion of the same set yields identical cells', () => {
        const segs: Array<[{ x: number; y: number }, { x: number; y: number }]> = [
            [P(0, 0), P(6, 0)],
            [P(6, 0), P(6, 6)],
            [P(6, 6), P(0, 6)],
            [P(0, 6), P(0, 0)],
            [P(3, 0), P(3, 6)], // chord
            [P(0, 3), P(6, 3)], // crossing chord
            [P(1, 1), P(2, 2)], // floating slit
        ];
        const orders = [
            [0, 1, 2, 3, 4, 5, 6],
            [6, 5, 4, 3, 2, 1, 0],
            [4, 0, 5, 1, 6, 2, 3],
            [2, 6, 0, 4, 1, 5, 3],
        ];
        const signatures = orders.map((ord) => {
            const arr = new Arrangement2D();
            for (const i of ord) arr.insertSegment(segs[i][0], segs[i][1]);
            return arr
                .cells()
                .map((c) => c.id)
                .sort()
                .join(';');
        });
        for (const sig of signatures) expect(sig).toBe(signatures[0]);
        // And the arrangement found the 4 quadrant cells:
        expect(signatures[0].split(';')).toHaveLength(4);
    });

    it('cellDiff: chord insertion kills the whole and creates two halves; interior points are sane', () => {
        const arr = new Arrangement2D();
        arr.insertSegment(P(0, 0), P(4, 0));
        arr.insertSegment(P(4, 0), P(4, 2));
        arr.insertSegment(P(4, 2), P(0, 2));
        arr.insertSegment(P(0, 2), P(0, 0));
        const before = arr.cells();
        expect(before).toHaveLength(1);
        const p = interiorPoint(before[0]);
        expect(p).not.toBeNull();
        expect(cellContains(before[0], p!)).toBe(true);

        arr.insertSegment(P(2, 0), P(2, 2));
        const after = arr.cells();
        const diff = Arrangement2D.cellDiff(before, after);
        // One region became two: no exact-id survivor; the left half (which
        // mutually contains the original's rep point) survives as "changed",
        // the other half is created.
        expect(diff.survived.filter((s) => !s.changed)).toHaveLength(0);
        expect(diff.survived.length + diff.created.length).toBe(2);
        expect(diff.survived.length + diff.killed.length).toBe(1);
    });
});

describe('interiorPoint', () => {
    const cell = (outer: Pt[]): Cell => ({ id: 'c', outer, holes: [] }) as unknown as Cell;

    it('is inside a triangle, not on one of its sides', () => {
        const c = cell([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 2 }]);
        const p = interiorPoint(c)!;
        expect(cellContains(c, p)).toBe(true);
        expect(p.x > 0.1 && p.y > 0.1 && p.x + p.y < 1.9).toBe(true);
    });

    it('is found where the first corner is straight but for rounding', () => {
        const c = cell([
            { x: 0, y: 0 },
            { x: 0.759678399254365, y: 1.012904532339154 },
            { x: 0.759678399254365, y: 2.012904532339154 },
            { x: -1.240321600745635, y: 2.012904532339154 },
            { x: -1.240321600745635, y: 0.012904532339153896 },
            { x: -1.2403216007456348, y: -0.5686136856871986 },
            { x: -0.04585053088712576, y: 0.08392883382288119 },
        ]);
        const p = interiorPoint(c);
        expect(p !== null && cellContains(c, p)).toBe(true);
    });
});
