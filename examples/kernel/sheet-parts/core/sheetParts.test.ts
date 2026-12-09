import { describe, expect, it } from 'vitest';
import { toDxf } from './export';
import { DEFAULTS, run } from './pipeline';
import { scoreTriangulation, spanPolygon } from './patch';
import { box, egg, tube, twistedBox } from './samples';
import { selfCrossings, unfoldPatch } from './unfold';
import { dist, type V3 } from './vec';

/** Every triangulation of a convex-index polygon 0..n−1 (Catalan many). */
function allTriangulations(a: number, b: number): [number, number, number][][] {
    if (b - a < 2) return [[]];
    const out: [number, number, number][][] = [];
    for (let m = a + 1; m < b; m++) {
        for (const left of allTriangulations(a, m)) for (const right of allTriangulations(m, b)) out.push([[a, m, b], ...left, ...right]);
    }
    return out;
}

function randomPolygon(n: number, seed: number): { pts: V3[]; nrm: V3[] } {
    let s = seed;
    const rnd = (): number => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    const pts: V3[] = [], nrm: V3[] = [];
    for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n;
        pts.push([Math.cos(a) * (1 + 0.3 * rnd()), Math.sin(a) * (1 + 0.3 * rnd()), 0.6 * (rnd() - 0.5)]);
        nrm.push([0.2 * (rnd() - 0.5), 0.2 * (rnd() - 0.5), 1]);
    }
    return { pts, nrm };
}

describe('Klincsek triangulation with bend cost', () => {
    it('finds the optimum that brute force finds', () => {
        for (const n of [5, 6, 7, 8]) for (const seed of [3, 17, 99]) {
            const { pts, nrm } = randomPolygon(n, seed);
            const w = { fit: 1, bend: 0.7 };
            const patch = spanPolygon(pts, nrm, w);
            const all = allTriangulations(0, n - 1);
            expect(all.length).toBe([5, 14, 42, 132][n - 5]);
            const best = Math.min(...all.map((t) => scoreTriangulation(pts, nrm, w, t, patch.sense)));
            expect(patch.cost).toBeCloseTo(best, 9);
            expect(scoreTriangulation(pts, nrm, w, patch.triangles, patch.sense)).toBeCloseTo(best, 9);
            expect(patch.triangles.length).toBe(n - 2);
        }
    });
});

describe('unfolding', () => {
    it('keeps every side and chord length', () => {
        const { pts, nrm } = randomPolygon(9, 41);
        const patch = spanPolygon(pts, nrm, { fit: 1, bend: 0.3 });
        const { flat } = unfoldPatch(pts, patch);
        for (const [i, j, k] of patch.triangles) for (const [a, b] of [[i, j], [j, k], [i, k]]) {
            expect(Math.hypot(flat[a][0] - flat[b][0], flat[a][1] - flat[b][1])).toBeCloseTo(dist(pts[a], pts[b]), 9);
        }
        expect(selfCrossings(flat)).toBe(0);
    });
});

describe('the whole pipeline', () => {
    it('makes a box into six exact rectangles', () => {
        const r = run(box(120, 80, 60), DEFAULTS);
        expect(r.drawn.length).toBe(6);
        for (const p of r.parts) { expect(p.problem).toBeUndefined(); expect(p.deviation).toBeLessThan(1e-9); }
        const areas = r.parts.map((p) => p.size[0] * p.size[1]).sort((a, b) => a - b);
        expect(areas.length).toBe(6);
    });

    it('slits an open tube and lays it flat with no gap from the model', () => {
        const r = run(tube(60, 150), { ...DEFAULTS, flex: 1, detail: 1e-6, maxPoints: 90 });
        expect(r.drawn.length).toBe(1);
        const part = r.parts[0];
        expect(part.problem).toBeUndefined();
        expect(part.deviation).toBeLessThan(1e-6);
        expect(r.outlines.seams.some((s) => s.regions[0] === s.regions[1])).toBe(true);
    });

    it('gives both parts of every seam the same points', () => {
        const r = run(twistedBox(120, 200), DEFAULTS);
        expect(r.drawn.length).toBe(6);
        for (const part of r.parts) expect(part.problem).toBeUndefined();
        // Each seam's total length is the same seen from either part.
        const bySide = new Map<string, number>();
        for (const o of r.outlines.regions) o.points.forEach((q, i) => {
            if (q.seam < 0) return;
            const next = o.points[(i + 1) % o.points.length];
            const key = `${q.seam}:${o.region}`;
            bySide.set(key, (bySide.get(key) ?? 0) + dist(q.p, next.p));
        });
        for (const [s, seam] of r.outlines.seams.entries()) {
            if (seam.regions[0] === seam.regions[1]) continue;
            expect(bySide.get(`${s}:${seam.regions[0]}`)).toBeCloseTo(bySide.get(`${s}:${seam.regions[1]}`)!, 9);
        }
    });

    it('splits an egg into parts that each lie flat', () => {
        const r = run(egg(80), { ...DEFAULTS, targetParts: 10 });
        expect(r.drawn.length).toBeGreaterThanOrEqual(10);
        for (const p of r.parts) expect(p.problem).toBeUndefined();
    });

    it('writes a DXF with one closed polyline per part and per sheet', () => {
        const r = run(box(120, 80, 60), DEFAULTS);
        const dxf = toDxf(r.drawn, r.sheets, 50);
        const closedCut = dxf.split('\r\n').filter((l, i, a) => l === 'POLYLINE' && a[i + 2] === 'CUT').length;
        expect(closedCut).toBe(6);
        expect(dxf.endsWith('EOF\r\n')).toBe(true);
    });
});
