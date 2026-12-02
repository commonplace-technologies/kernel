/**
 * The exact NURBS conversions the `.3dm` import uses before a surface
 * becomes a kernel NURBS face: clamping a periodic surface, raising a
 * degree to 3, cutting a surface in two, and reading a side as Bézier
 * pieces. Each is exact, so each is measured against the surface it came
 * from, point for point, at the same parameters.
 */
import { describe, it, expect } from 'vitest';
import {
    nurbsDomain, nurbsSurfacePoint, nurbsSurfaceProblem, sidePieces, splitNurbsSurface, toClampedBicubic, type ImportBezier,
} from './importNurbs';
import type { ImportNurbsSurface, Vec3 } from './ImportIR';

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A quarter-circle-per-span rational quadratic tube (a cylinder of radius 2, height 3), degree 2 × 1. */
function tube(): ImportNurbsSurface {
    const r = 2, h = 3, s = Math.SQRT1_2;
    const ring: [number, number, number][] = [[1, 0, 1], [1, 1, s], [0, 1, 1], [-1, 1, s], [-1, 0, 1], [-1, -1, s], [0, -1, 1], [1, -1, s], [1, 0, 1]];
    const controls: Vec3[] = [], weights: number[] = [];
    for (const [x, y, w] of ring) for (const z of [0, h]) { controls.push([r * x, r * y, z]); weights.push(w); }
    return {
        degreeU: 2, degreeV: 1, countU: 9, countV: 2, controls, weights,
        knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1], knotsV: [0, 0, 1, 1],
    };
}

/** A periodic cubic band (unclamped uniform knots in u, the first three controls repeated). */
function periodicBand(): ImportNurbsSurface {
    const nu = 7;
    const controls: Vec3[] = [], weights: number[] = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < 4; j++) {
        const a = (2 * Math.PI * (i % 4)) / 4;
        controls.push([Math.cos(a), Math.sin(a), j / 3]);
        weights.push(1);
    }
    return { degreeU: 3, degreeV: 3, countU: nu, countV: 4, controls, weights, knotsU: [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

function worstOver(a: ImportNurbsSurface, b: ImportNurbsSurface, dom = nurbsDomain(b)): number {
    let worst = 0;
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 6; j++) {
        const u = dom[0] + ((dom[1] - dom[0]) * i) / 12, v = dom[2] + ((dom[3] - dom[2]) * j) / 6;
        worst = Math.max(worst, dist(nurbsSurfacePoint(a, u, v), nurbsSurfacePoint(b, u, v)));
    }
    return worst;
}

const bezierAt = (z: ImportBezier, t: number): Vec3 => {
    const B = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
    let x = 0, y = 0, w = 0, q = 0;
    for (let k = 0; k < 4; k++) { const c = B[k] * z.weights[k]; x += z.controls[k][0] * c; y += z.controls[k][1] * c; q += z.controls[k][2] * c; w += c; }
    return [x / w, y / w, q / w];
};

describe('exact NURBS conversions for the .3dm import', () => {
    it('raises a rational quadratic × linear tube to bicubic, every point where it was', () => {
        const s = tube();
        const b = toClampedBicubic(s)!;
        expect(nurbsSurfaceProblem(b)).toBeNull();
        expect([b.degreeU, b.degreeV]).toEqual([3, 3]);
        expect(worstOver(s, b)).toBeLessThan(1e-12);
        // Still a circle of radius 2.
        for (const u of [0.1, 0.37, 0.8]) {
            const p = nurbsSurfacePoint(b, u, 0.5);
            expect(Math.hypot(p[0], p[1])).toBeCloseTo(2, 12);
        }
    });

    it('clamps a periodic band at its domain ends, the same surface', () => {
        const s = periodicBand();
        const b = toClampedBicubic(s)!;
        expect(nurbsSurfaceProblem(b)).toBeNull();
        expect(nurbsDomain(b)).toEqual([0, 4, 0, 1]);
        expect(worstOver(s, b)).toBeLessThan(1e-12);
        // Closed: the two u-sides are one curve.
        for (const v of [0, 0.4, 1]) expect(dist(nurbsSurfacePoint(b, 0, v), nurbsSurfacePoint(b, 4, v))).toBeLessThan(1e-12);
    });

    it('cuts a surface in two at a parameter, each part the surface over its half', () => {
        const b = toClampedBicubic(tube())!;
        for (const t of [0.5, 0.3]) {
            const [lo, hi] = splitNurbsSurface(b, 'u', t);
            expect(nurbsSurfaceProblem(lo)).toBeNull();
            expect(nurbsSurfaceProblem(hi)).toBeNull();
            expect(nurbsDomain(lo).slice(0, 2)).toEqual([0, t]);
            expect(nurbsDomain(hi).slice(0, 2)).toEqual([t, 1]);
            expect(worstOver(b, lo)).toBeLessThan(1e-12);
            expect(worstOver(b, hi)).toBeLessThan(1e-12);
        }
        const [, top] = splitNurbsSurface(b, 'v', 0.25);
        expect(worstOver(b, top)).toBeLessThan(1e-12);
    });

    it('reads a side as Bézier pieces between two parameters, one per knot span, end to end on the side', () => {
        const b = toClampedBicubic(tube())!;
        const pieces = sidePieces(b, 0, 0.1, 0.6);
        // Spans [0.1, 0.25], [0.25, 0.5], [0.5, 0.6].
        expect(pieces).toHaveLength(3);
        const ts = [[0.1, 0.25], [0.25, 0.5], [0.5, 0.6]];
        pieces.forEach((z, k) => {
            for (const f of [0, 0.3, 0.7, 1]) {
                const u = ts[k][0] + (ts[k][1] - ts[k][0]) * f;
                // A Bézier piece's own parameter is not the surface's (rational reparametrization), but its ends are,
                // and every point lies on the circle at the side's height.
                const p = bezierAt(z as ImportBezier, f);
                expect(Math.hypot(p[0], p[1])).toBeCloseTo(2, 12);
                expect(p[2]).toBeCloseTo(0, 12);
                if (f === 0 || f === 1) expect(dist(p, nurbsSurfacePoint(b, u, 0))).toBeLessThan(1e-12);
            }
        });
        // The east side (u = 1) is the straight seam.
        const [seam] = sidePieces(b, 1, 0, 1);
        expect(dist(seam.controls[0], [2, 0, 0])).toBeLessThan(1e-12);
        expect(dist(seam.controls[3], [2, 0, 3])).toBeLessThan(1e-12);
    });

    it('refuses a degree above 3', () => {
        const s = tube();
        expect(toClampedBicubic({ ...s, degreeU: 4 })).toBeNull();
    });
});

describe('sidePieces', () => {
    // A bicubic with one inner knot along u, at 0.5: a side ends there or runs on past it.
    const knotsU = [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV = [0, 0, 0, 0, 1, 1, 1, 1];
    const controls: Vec3[] = [];
    for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) controls.push([i, j, (i * j) % 3]);
    const s: ImportNurbsSurface = { degreeU: 3, degreeV: 3, countU: 5, countV: 4, controls, weights: controls.map(() => 1), knotsU, knotsV };

    it('takes an end a hair past a knot as at it: no sliver of a piece beyond (ABC 00062695, 00067046, 00069314)', () => {
        for (const b of [0.5 + 3e-13, 0.5 - 3e-13]) {
            const pieces = sidePieces(s, 0, 0.2, b);
            expect(pieces).toHaveLength(1);
            const end = pieces[0].controls[pieces[0].controls.length - 1], at = nurbsSurfacePoint(s, 0.5, 0);
            for (let k = 0; k < 3; k++) expect(end[k]).toBeCloseTo(at[k], 12);
        }
        expect(sidePieces(s, 0, 0.2, 0.5 + 1e-6)).toHaveLength(2);
    });
});
