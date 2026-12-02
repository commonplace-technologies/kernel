/**
 * ADR-108 K4 — the cell triangulation of a grid-kind region: exact cover,
 * one cell per triangle, no T-junctions, counter-clockwise.
 */
import { describe, expect, it } from 'vitest';
import { evenGrid, gridCrossings, splitRingAtGrid, triangulateGridRegion } from './GridRegionTrim';
import type { UvPoint, UvTriangle } from './RuledStripTrim';

const area = (t: UvTriangle) => ((t.b[0] - t.a[0]) * (t.c[1] - t.a[1]) - (t.c[0] - t.a[0]) * (t.b[1] - t.a[1])) / 2;
const ringArea = (r: readonly UvPoint[]) => {
    let s = 0;
    for (let i = 0; i < r.length; i++) s += r[i][0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * r[i][1];
    return s / 2;
};
const key = (p: UvPoint) => `${p[0]},${p[1]}`;

/** Every directed edge has its reverse, except on the region's boundary. */
function openEdges(tris: readonly UvTriangle[]): Array<[UvPoint, UvPoint]> {
    const edges = new Map<string, [UvPoint, UvPoint]>();
    for (const t of tris) for (const [p, q] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as const) edges.set(`${key(p)}>${key(q)}`, [p, q]);
    const out: Array<[UvPoint, UvPoint]> = [];
    for (const [k, e] of edges) {
        const [a, b] = k.split('>');
        if (!edges.has(`${b}>${a}`)) out.push(e);
    }
    return out;
}

function inOneCell(t: UvTriangle, u: readonly number[], v: readonly number[]): boolean {
    const cell = (g: readonly number[], xs: number[]) => {
        const lo = Math.min(...xs), hi = Math.max(...xs);
        return g.some((x, i) => i + 1 < g.length && lo >= x - 1e-15 && hi <= g[i + 1] + 1e-15);
    };
    return cell(u, [t.a[0], t.b[0], t.c[0]]) && cell(v, [t.a[1], t.b[1], t.c[1]]);
}

describe('ADR-108 K4 — GridRegionTrim', () => {
    const u = evenGrid(7), v = evenGrid(5);

    it('the whole square: covered once, every triangle in a cell, closed but for the square', () => {
        const tris = triangulateGridRegion([], u, v);
        expect(tris.every((t) => area(t) > 0)).toBe(true);
        expect(tris.reduce((s, t) => s + area(t), 0)).toBeCloseTo(1, 12);
        expect(tris.every((t) => inOneCell(t, u, v))).toBe(true);
        // The open edges are the square's sides, split at the grid.
        const open = openEdges(tris);
        for (const [p, q] of open) {
            const onSide = (p[0] === q[0] && (p[0] === 0 || p[0] === 1)) || (p[1] === q[1] && (p[1] === 0 || p[1] === 1));
            expect(onSide).toBe(true);
        }
        const sideLength = open.reduce((s, [p, q]) => s + Math.hypot(q[0] - p[0], q[1] - p[1]), 0);
        expect(sideLength).toBeCloseTo(4, 12);
    });

    it('a region with a slanted outline and a hole: exact cover, in cells, the only open edges are the rings', () => {
        const outer = splitRingAtGrid([[0.05, 0.1], [0.93, 0.02], [0.81, 0.97], [0.12, 0.74]], u, v);
        const hole = splitRingAtGrid([[0.3, 0.3], [0.31, 0.62], [0.58, 0.55], [0.6, 0.33]], u, v);
        const tris = triangulateGridRegion([hole], u, v, outer);
        expect(tris.every((t) => area(t) > 0)).toBe(true);
        expect(tris.reduce((s, t) => s + area(t), 0)).toBeCloseTo(Math.abs(ringArea(outer)) - Math.abs(ringArea(hole)), 12);
        expect(tris.every((t) => inOneCell(t, u, v))).toBe(true);
        const ringEdges = new Set<string>();
        for (const r of [outer, hole]) for (let i = 0; i < r.length; i++) {
            const p = r[i], q = r[(i + 1) % r.length];
            ringEdges.add(`${key(p)}>${key(q)}`);
            ringEdges.add(`${key(q)}>${key(p)}`);
        }
        for (const [p, q] of openEdges(tris)) expect(ringEdges.has(`${key(p)}>${key(q)}`)).toBe(true);
    });

    it('a ring whose sides cross cell lines between its points is split there, not sent to the column fallback', () => {
        // ABC 00060838: a NURBS face's rim samples (sevenths, from the
        // neighbor that fixed them) beside the face's own even cell lines
        // (quarters). Each cell either side of a quarter line saw one
        // segment run past it, could not close, and the column fallback cut
        // the face into tens of thousands of row-clipped fans.
        const uq = [0, 1 / 7, 0.25, 2 / 7, 3 / 7, 0.5, 4 / 7, 5 / 7, 0.75, 6 / 7, 1];
        const vq = evenGrid(25);
        const sevenths = Array.from({ length: 8 }, (_, i) => (i === 7 ? 1 : i / 7));
        const side = Array.from({ length: 400 }, (_, i) => (i + 1) / 401);
        const outer: UvPoint[] = [
            ...sevenths.map((x) => [x, 0] as UvPoint),
            ...side.map((y) => [1, y] as UvPoint),
            ...sevenths.slice().reverse().map((x) => [x, 1] as UvPoint),
            ...side.slice().reverse().map((y) => [0, y] as UvPoint),
        ];
        const tris = triangulateGridRegion([], uq, vq, outer);
        expect(tris.every((t) => area(t) > 0)).toBe(true);
        expect(tris.reduce((s, t) => s + area(t), 0)).toBeCloseTo(1, 12);
        expect(tris.every((t) => inOneCell(t, uq, vq))).toBe(true);
        // Every corner is a ring point, a grid node or a crossing of the
        // ring with a cell line: no fan centers.
        const ring = new Set(outer.map(key));
        for (const t of tris) for (const c of [t.a, t.b, t.c]) expect(ring.has(key(c)) || (uq.includes(c[0]) && vq.includes(c[1]))).toBe(true);
        // About two triangles per ring point and per cell (the column
        // fallback made over 40,000 here).
        expect(tris.length).toBeLessThan(2 * (outer.length + (uq.length - 1) * (vq.length - 1)));
    });

    it('crossings are the same from either end, and land on their line exactly', () => {
        const p: UvPoint = [0.07, 0.11], q: UvPoint = [0.88, 0.93];
        const a = gridCrossings(p, q, u, v), b = gridCrossings(q, p, u, v).reverse();
        expect(a).toEqual(b);
        for (const c of a) expect(u.includes(c[0]) || v.includes(c[1])).toBe(true);
    });
});

describe('GridRegionTrim — rows with many ring edges', () => {
    it('covers the square less a finely sampled hole, the rows asked at the same heights again and again', () => {
        // 400 points round the hole: each row holds dozens of its edges, so
        // the row's crossings of a cell's bottom, top and center are kept.
        const grid = evenGrid(12);
        const n = 400;
        const ring: UvPoint[] = [];
        for (let k = 0; k < n; k++) {
            const a = (-2 * Math.PI * k) / n;
            ring.push([0.5 + 0.3 * Math.cos(a) + 0.01 * Math.cos(9 * a), 0.5 + 0.3 * Math.sin(a)]);
        }
        const hole = splitRingAtGrid(ring, grid, grid);
        const holeArea = -hole.reduce((s, p, i) => {
            const q = hole[(i + 1) % hole.length];
            return s + (p[0] * q[1] - q[0] * p[1]) / 2;
        }, 0);
        const tris = triangulateGridRegion([hole], grid, grid);
        const area = (t: UvTriangle) => ((t.b[0] - t.a[0]) * (t.c[1] - t.a[1]) - (t.c[0] - t.a[0]) * (t.b[1] - t.a[1])) / 2;
        expect(tris.every((t) => area(t) > 0)).toBe(true);
        expect(tris.reduce((s, t) => s + area(t), 0)).toBeCloseTo(1 - holeArea, 12);
    });
});
