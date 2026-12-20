/**
 * ADR-108 K6 — `Arrangement2D` takes curves: circular arcs (full circles
 * included) and Béziers, crossed through ADR-108 K1.
 *
 * Every expected area is a closed form (circle, circular segment, lens) or,
 * for a Bézier, an independent dense shoelace; nothing reads the code under
 * test for its truth.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Arrangement2D, cellContains, interiorPoint, type Cell } from './Arrangement2D';
import type { Curve2D } from './Curve2D';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

const circle = (cx: number, cy: number, r: number, a0 = 0, sweep = 2 * Math.PI): Curve2D => ({
    kind: 'arc', cx, cy, r, a0, sweep,
});
/** Area of the circular segment cut off by a chord at distance `d` from the center. */
const segmentArea = (r: number, d: number) => r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);

const sortedAreas = (arr: Arrangement2D) => arr.cells().map((c) => c.area).sort((a, b) => a - b);

function rect(arr: Arrangement2D, x0: number, y0: number, x1: number, y1: number): number[] {
    return [
        arr.insertSegment({ x: x0, y: y0 }, { x: x1, y: y0 }),
        arr.insertSegment({ x: x1, y: y0 }, { x: x1, y: y1 }),
        arr.insertSegment({ x: x1, y: y1 }, { x: x0, y: y1 }),
        arr.insertSegment({ x: x0, y: y1 }, { x: x0, y: y0 }),
    ];
}

function expectAreas(actual: number[], expected: number[], tol = 1e-9) {
    expect(actual.length).toBe(expected.length);
    const e = [...expected].sort((a, b) => a - b);
    actual.forEach((a, i) => expect(Math.abs(a - e[i])).toBeLessThan(tol * Math.max(1, Math.abs(e[i]))));
}

describe('ADR-108 K6 — Arrangement2D with curved fragments', () => {
    it('a lone circle is one vertex, one fragment, one cell of area πr²', () => {
        const arr = new Arrangement2D();
        arr.insertCurve(circle(3, -2, 1.5));
        expect(arr.vertexCount).toBe(1);
        expect(arr.fragmentCount).toBe(1);
        expectAreas(sortedAreas(arr), [Math.PI * 1.5 * 1.5]);
        expect(arr.failure).toBeNull();
    });

    it('a clockwise circle is stored counter-clockwise (one cell, positive area)', () => {
        const arr = new Arrangement2D();
        arr.insertCurve(circle(0, 0, 2, 1, -2 * Math.PI));
        expectAreas(sortedAreas(arr), [4 * Math.PI]);
    });

    it.each([
        ['centered on the edge', 2, 2],
        ['below the edge', 2, 1.6],
        ['above the edge', 2, 2.45],
    ])('a circle across a rectangle edge (%s): remainder, lens and bulge are the segment areas', (_l, cx, cy) => {
        const r = 1;
        const arr = new Arrangement2D();
        rect(arr, 0, 0, 4, 2);
        arr.insertCurve(circle(cx, cy, r, 0.3));
        const d = cy - 2; // signed distance of the center above the top edge
        const below = d >= 0 ? segmentArea(r, d) : Math.PI * r * r - segmentArea(r, -d);
        const above = Math.PI * r * r - below;
        expectAreas(sortedAreas(arr), [8 - below, below, above]);
        expect(arr.vertexCount).toBe(7); // 4 corners, 2 crossings, the circle's own start
    });

    it('the result does not depend on insertion order (circle first)', () => {
        const a = new Arrangement2D();
        a.insertCurve(circle(2, 1.6, 1, 0.3));
        rect(a, 0, 0, 4, 2);
        const b = new Arrangement2D();
        rect(b, 0, 0, 4, 2);
        b.insertCurve(circle(2, 1.6, 1, 0.3));
        expectAreas(sortedAreas(a), sortedAreas(b), 1e-12);
    });

    it('two crossing circles: two crescents and the lens', () => {
        const r = 1;
        const d = 1.2;
        const arr = new Arrangement2D();
        arr.insertCurve(circle(0, 0, r));
        arr.insertCurve(circle(d, 0, r, 2));
        const lens = 2 * segmentArea(r, d / 2);
        expectAreas(sortedAreas(arr), [Math.PI - lens, Math.PI - lens, lens]);
    });

    it('internally tangent circles: the small disc and the crescent (tangent star sorted by curvature)', () => {
        const arr = new Arrangement2D();
        arr.insertCurve(circle(0, 0, 2));
        arr.insertCurve(circle(1, 0, 1)); // touches the big circle at (2, 0), where both start
        expectAreas(sortedAreas(arr), [Math.PI, 3 * Math.PI]);
        const arr2 = new Arrangement2D();
        arr2.insertCurve(circle(1, 0, 1, Math.PI / 3));
        arr2.insertCurve(circle(0, 0, 2, 1));
        expectAreas(sortedAreas(arr2), [Math.PI, 3 * Math.PI]);
    });

    it('a circle tangent to a line: the disc, and the rectangle it touches', () => {
        const arr = new Arrangement2D();
        rect(arr, 0, 0, 4, 2);
        arr.insertCurve(circle(2, 3, 1, 0.7)); // touches the top edge at (2, 2) from above
        expectAreas(sortedAreas(arr), [Math.PI, 8]);
        const arr2 = new Arrangement2D();
        rect(arr2, 0, 0, 4, 2);
        arr2.insertCurve(circle(2, 1.5, 0.5, 0.7)); // touches the top edge at (2, 2) from below
        expectAreas(sortedAreas(arr2), [Math.PI / 4, 8 - Math.PI / 4]);
        const arr3 = new Arrangement2D();
        rect(arr3, 0, 0, 4, 2);
        arr3.insertCurve(circle(2, 1, 1, 0.7)); // touches top AND bottom: the remainder falls in two
        expectAreas(sortedAreas(arr3), [Math.PI, (8 - Math.PI) / 2, (8 - Math.PI) / 2]);
    });

    it('an arc and its chord make a half-disc (a lens of two fragments between one pair of vertices)', () => {
        const arr = new Arrangement2D();
        arr.insertSegment({ x: -1, y: 0 }, { x: 1, y: 0 });
        arr.insertCurve(circle(0, 0, 1, 0, Math.PI));
        expect(arr.fragmentCount).toBe(2);
        expect(arr.vertexCount).toBe(2);
        expectAreas(sortedAreas(arr), [Math.PI / 2]);
        // Re-drawing the same arc adds an owner, not a duplicate.
        arr.insertCurve(circle(0, 0, 1, Math.PI, -Math.PI));
        expect(arr.fragmentCount).toBe(2);
    });

    it('an arc on the same circle as another shares the overlap', () => {
        const arr = new Arrangement2D();
        arr.insertSegment({ x: -1, y: 0 }, { x: 1, y: 0 });
        arr.insertCurve(circle(0, 0, 1, 0, Math.PI)); // upper half
        arr.insertCurve(circle(0, 0, 1, Math.PI / 2, Math.PI)); // upper-left quarter + lower-left quarter
        // Fragments: the chord, two upper quarters, one lower-left quarter.
        expect(arr.fragmentCount).toBe(4);
        expectAreas(sortedAreas(arr), [Math.PI / 2]);
    });

    it('a cubic Bézier and its chord bound the region the dense polyline says', () => {
        const ctrl = [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 3, y: -1 }, { x: 4, y: 1 }];
        const arr = new Arrangement2D();
        arr.insertSegment({ x: 0, y: 0 }, { x: 4, y: 1 });
        arr.insertCurve({ kind: 'bezier', ctrl });
        // Truth: independent dense shoelace of each lobe (the curve crosses its chord once).
        const N = 200_000;
        const B = (t: number) => {
            const s = 1 - t;
            return {
                x: s * s * s * ctrl[0].x + 3 * s * s * t * ctrl[1].x + 3 * s * t * t * ctrl[2].x + t * t * t * ctrl[3].x,
                y: s * s * s * ctrl[0].y + 3 * s * s * t * ctrl[1].y + 3 * s * t * t * ctrl[2].y + t * t * t * ctrl[3].y,
            };
        };
        // Signed area between curve and chord as a function of t (Green).
        let pos = 0;
        let neg = 0;
        const side = (p: { x: number; y: number }) => (4 * p.y - 1 * p.x); // > 0 above the chord
        let prev = B(0);
        for (let i = 1; i <= N; i++) {
            const q = B(i / N);
            // Trapezoid between chord and curve, measured perpendicular to the chord.
            const h0 = side(prev) / Math.hypot(4, 1);
            const h1 = side(q) / Math.hypot(4, 1);
            const ds = ((q.x - prev.x) * 4 + (q.y - prev.y) * 1) / Math.hypot(4, 1);
            const a = ((h0 + h1) / 2) * ds;
            if (a > 0) pos += a;
            else neg -= a;
            prev = q;
        }
        expectAreas(sortedAreas(arr), [pos, neg], 1e-6);
    });

    it('a line across a circle splits it; erasing the line heals nothing on the circle (two arcs remain)', () => {
        const arr = new Arrangement2D();
        arr.insertCurve(circle(0, 0, 1, 0.4));
        const chord = arr.insertSegment({ x: -2, y: 0.5 }, { x: 2, y: 0.5 });
        expectAreas(sortedAreas(arr), [segmentArea(1, 0.5), Math.PI - segmentArea(1, 0.5)]);
        arr.removeSegment(chord);
        expectAreas(sortedAreas(arr), [Math.PI]);
    });

    it('point-in-cell reads the curve, not its chord, and the interior point is inside', () => {
        const arr = new Arrangement2D();
        arr.insertSegment({ x: -1, y: 0 }, { x: 1, y: 0 });
        arr.insertCurve(circle(0, 0, 1, 0, Math.PI));
        const cell: Cell = arr.cells()[0];
        // Just inside the arc, well outside any chord polygon of 4 samples.
        expect(cellContains(cell, { x: 0.999 * Math.cos(1.3), y: 0.999 * Math.sin(1.3) })).toBe(true);
        expect(cellContains(cell, { x: 1.001 * Math.cos(1.3), y: 1.001 * Math.sin(1.3) })).toBe(false);
        expect(cellContains(cell, { x: 0, y: -0.01 })).toBe(false);
        const rep = interiorPoint(cell)!;
        expect(rep).not.toBeNull();
        expect(Math.hypot(rep.x, rep.y)).toBeLessThan(1);
        expect(rep.y).toBeGreaterThan(0);
    });

    it('a circle inside a rectangle is a hole of the rectangle cell', () => {
        const arr = new Arrangement2D();
        rect(arr, 0, 0, 10, 10);
        arr.insertCurve(circle(5, 5, 2));
        const cells = arr.cells().sort((a, b) => a.area - b.area);
        expectAreas(cells.map((c) => c.area), [4 * Math.PI, 100 - 4 * Math.PI]);
        expect(cells[1].holes.length).toBe(1);
        expect(cellContains(cells[1], { x: 5, y: 5 })).toBe(false);
        expect(cellContains(cells[0], { x: 5, y: 5 })).toBe(true);
    });

    it('a dangling arc inside a face is a zero-area hole contour', () => {
        const arr = new Arrangement2D();
        rect(arr, 0, 0, 10, 10);
        arr.insertCurve(circle(5, 5, 2, 0, Math.PI));
        const cells = arr.cells();
        expect(cells.length).toBe(1);
        expectAreas([cells[0].area], [100]);
    });

    it('a line crossing the chord line of an arc does not split the arc there (found by the K6 fuzz)', () => {
        // The arc runs from (3, 1) to (2, 3); its other crossing with the line
        // x + y = 5 is (3.125, 1.875), and its end (2, 3) lies on that line too,
        // so the chord between those two points lies ON the line. A second
        // line through (2.5, 2.5) used to "find" the arc as the line piece
        // containing that point and split it there.
        const arc = (() => {
            const cx = 1.75;
            const cy = 1.625;
            const r = Math.sqrt(1.953125);
            const t0 = Math.atan2(1 - cy, 3 - cx);
            const t1 = Math.atan2(3 - cy, 2 - cx);
            return { kind: 'arc' as const, cx, cy, r, a0: t0, sweep: t1 - t0 };
        })();
        const forward = new Arrangement2D();
        forward.insertSegment({ x: 1, y: 4 }, { x: 4, y: 1 });
        forward.insertCurve(arc);
        forward.insertSegment({ x: 2, y: 5 }, { x: 3, y: 0 });
        const reverse = new Arrangement2D();
        reverse.insertSegment({ x: 2, y: 5 }, { x: 3, y: 0 });
        reverse.insertCurve(arc);
        reverse.insertSegment({ x: 1, y: 4 }, { x: 4, y: 1 });
        expect(forward.cells().length).toBe(2);
        expectAreas(sortedAreas(forward), sortedAreas(reverse), 1e-9);
        // Every curved fragment still lies on the circle.
        for (const f of forward.allFragments()) {
            if (!f.curve || f.curve.kind !== 'arc') continue;
            for (const v of [f.a, f.b]) {
                const p = forward.vertexPosition(v)!;
                expect(Math.abs(Math.hypot(p.x - 1.75, p.y - 1.625) - Math.sqrt(1.953125))).toBeLessThan(1e-9);
            }
        }
    });

    // Tool fuzzer pin `two-circles-past-rectangle-inner-overlap`: a circle
    // drawn round a rectangle that already holds a circle took that circle
    // as its own hole, because the smallest container was read off
    // `cell.area` after the rectangle had been subtracted from it.
    it('a circle round a rectangle round a circle: each hole goes to the cell just outside it', () => {
        const arr = new Arrangement2D();
        rect(arr, -1, 4, 3.5, 7.5);
        arr.insertCurve(circle(1.25, 5.75, 1));
        arr.insertCurve(circle(1.25, 5.75, 3));
        const cells = [...arr.cells()].sort((a, b) => a.area - b.area);
        expectAreas(cells.map((c) => c.area), [Math.PI, 4.5 * 3.5 - Math.PI, 9 * Math.PI - 4.5 * 3.5]);
        expect(cells.map((c) => c.holes.length)).toEqual([0, 1, 1]);
    });
});
