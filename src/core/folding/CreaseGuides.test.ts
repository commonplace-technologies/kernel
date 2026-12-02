/**
 * Crease-pattern design aids as guide segments,
 * each in its face's plane and clipped to it.
 */
import { describe, expect, it } from 'vitest';
import type { Point3 } from '../half-edge/KernelQuery';
import { drawPattern, singleVertex } from './FoldSheet.testutil';
import { creaseGrid, edgeDivisions, kawasakiCompletions, sectorBisectors, type CreaseGuidesResult, type GuideSegment } from './CreaseGuides';

const square = () => drawPattern([[0, 0], [4, 0], [4, 4], [0, 4]], [0, 1, 2, 3], []);
const segs = (r: CreaseGuidesResult): readonly GuideSegment[] => {
    if (!r.ok) throw new Error(r.message);
    return r.segments;
};
const len = ([a, b]: GuideSegment) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
/** Direction in degrees, [0, 180). */
const bearing = ([a, b]: GuideSegment) => {
    const d = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    return Math.round(((d % 180) + 180) % 180 * 1e6) / 1e6;
};
const within = (p: Point3) => p[0] > -1e-9 && p[0] < 4 + 1e-9 && p[1] > -1e-9 && p[1] < 4 + 1e-9 && Math.abs(p[2]) < 1e-12;

describe('crease grids', () => {
    it('lays a square grid inside the face: n − 1 lines each way, side to side', () => {
        const f = square();
        const s = segs(creaseGrid(f.q, f.q.faceIds()[0], 'square', 4));
        expect(s).toHaveLength(6);
        for (const g of s) {
            expect(len(g)).toBeCloseTo(4, 9);
            expect([0, 90]).toContain(bearing(g));
        }
    });

    it('adds the 45° diagonals through every grid point for box pleating', () => {
        const f = square();
        const s = segs(creaseGrid(f.q, f.q.faceIds()[0], 'box-pleat', 2));
        expect(s).toHaveLength(8);
        expect(s.filter((g) => bearing(g) === 45)).toHaveLength(3);
        expect(s.filter((g) => bearing(g) === 135)).toHaveLength(3);
        expect(Math.max(...s.map(len))).toBeCloseTo(4 * Math.SQRT2, 9);
    });

    it('lays a triangle grid of three families 60° apart, all inside the face', () => {
        const f = square();
        const s = segs(creaseGrid(f.q, f.q.faceIds()[0], 'triangle', 4));
        expect(new Set(s.map(bearing))).toEqual(new Set([0, 60, 120]));
        for (const [a, b] of s) { expect(within(a)).toBe(true); expect(within(b)).toBe(true); }
    });

    it('draws the 22.5° reference lines from the corners, mid-sides and center', () => {
        const f = square();
        const s = segs(creaseGrid(f.q, f.q.faceIds()[0], '22.5', 1));
        const t = Math.tan(Math.PI / 8);
        // From the corner (0, 0) at 22.5°, out to the far side at height 4 tan 22.5°.
        expect(s.some(([a, b]) => Math.hypot(a[0], a[1]) < 1e-9 && Math.abs(b[0] - 4) < 1e-9 && Math.abs(b[1] - 4 * t) < 1e-9)).toBe(true);
        for (const g of s) expect((bearing(g) / 22.5) % 1).toBeCloseTo(0, 6);
        // A line through several reference points is laid once.
        const keys = s.map(([a, b]) => [a, b].map((p) => p.map((x) => x.toFixed(6)).join()).sort().join('|'));
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('refuses a face that is not there', () => {
        const f = square();
        expect(creaseGrid(f.q, 'nope', 'square', 4).ok).toBe(false);
    });
});

describe('reference lines at a vertex and along an edge', () => {
    const centre = (f: ReturnType<typeof singleVertex>) => f.vertices[0].id;

    it('halves each angle at a vertex, across the face it lies in', () => {
        const f = singleVertex([0, 60, 160, 280]);
        const s = segs(sectorBisectors(f.q, centre(f)));
        expect(s).toHaveLength(4);
        const directions = s.map(([a, b]) => Math.round(((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + 360) % 360)).sort((x, y) => x - y);
        expect(directions).toEqual([30, 110, 220, 320]);
        for (const [a] of s) expect(Math.hypot(a[0], a[1])).toBeLessThan(1e-9);
    });

    it('shows where one more crease makes a vertex of three satisfy Kawasaki', () => {
        // Sectors 90°, 90°, 180°: a fourth crease at 270° makes them alternate to 180°.
        const f = singleVertex([0, 90, 180]);
        const s = segs(kawasakiCompletions(f.q, centre(f)));
        expect(s).toHaveLength(1);
        const [a, b] = s[0];
        expect(Math.atan2(b[1] - a[1], b[0] - a[0])).toBeCloseTo(-Math.PI / 2, 9);
        // A vertex of four needs none.
        const four = singleVertex();
        const none = kawasakiCompletions(four.q, centre(four));
        expect(!none.ok && none.code).toBe('no-guides');
    });

    it('divides an edge into parts with lines across the face', () => {
        const f = square();
        const bottom = f.q.edgeIds().find((id) => {
            const e = f.q.edge(id)!;
            return [e.start!, e.end].every((v) => Math.abs(f.q.position(v)![1]) < 1e-12);
        })!;
        const s = segs(edgeDivisions(f.q, bottom, 4));
        expect(s).toHaveLength(3);
        expect(s.map(([a]) => Math.round(a[0] * 1e9) / 1e9).sort()).toEqual([1, 2, 3]);
        for (const g of s) expect(len(g)).toBeCloseTo(4, 9);
    });
});
